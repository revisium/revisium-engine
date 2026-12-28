// Regression and feature tests (counted apart): an index build at close and at a worker's death, the whole file.
// A held snapshot keeps `create index concurrently` waiting, so a build runs as long as the test wants.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, test } from 'node:test';
import create from '@revisium/engine';
import { closeAll, DB, engine, PLUGINS, q, side, SLACK, sleep, until } from '../harness/db.ts';
import { buildWaits, holdSnapshot, library, nameOf, uidOf, yearSpec } from '../harness/indexes.ts';
import { num, obj, str } from '../dsl/schema.ts';

afterEach(closeAll);
const declareYear = [{ op: 'add', path: '/x-indexes', value: [{ fields: [['year']] }] }] as const;
const SHORT = { lease: 1000 };
const WORKER = new URL('../harness/worker.ts', import.meta.url).pathname;
const CHILD_NAME = 'close-build-worker';
const buildsEnded = async () => !(await q(`select from job where kind = 'index' and state = 'new'`)).length;
const stateOf = async (job: string) => (await q('select state from job where id = $1', [job]))[0].state;

// docs/architecture/jobs.md: an index job neither waits for nor holds back any other job.
void test('a build that waits for a snapshot does not hold back a migration of another project', async () => {
  const root = await engine(DB, SHORT);
  const p = await library('close-build-busy', root, 0, obj({ title: str, year: num }));
  await root.createProject('close-build-other', { tables: { notes: obj({ text: str }) } });
  const other = await root.project('close-build-other');
  const release = await holdSnapshot();
  try {
    await p.patchSchema('main', 'books', [...declareYear]);
    await until('the build waits', buildWaits);
    const { job } = await other.patchSchema(
      'main',
      'notes',
      [{ op: 'add', path: '/properties/n', value: { type: 'number', default: 0 } }],
      { wait: false },
    );
    await until('the migration ends while the build waits', async () => (await stateOf(job!)) === 'done', 5_000);
  } finally {
    await release();
  }
});

// An engine outside the harness, which closes it itself, with a build of `project` waiting for a held snapshot. A setup
// that fails releases the snapshot and closes the engine: the harness's close would wait for that client.
async function closingDuringBuild(project: string) {
  await engine(DB, { worker: false }); // the database, made and initialised
  const closing = create(DB, PLUGINS, SHORT);
  let release: (() => Promise<void>) | undefined;
  try {
    await closing.init();
    const p = await library(project, closing, 0, obj({ title: str, year: num }));
    release = await holdSnapshot();
    const [job] = (await p.patchSchema('main', 'books', [...declareYear])).pending!;
    await until('the build waits', buildWaits);
    return { closing, job, release };
  } catch (e) {
    await release?.();
    await closing.close({ timeout: 0 });
    throw e;
  }
}

void test('close() during a build that waits for a snapshot cancels it after one lease; the job keeps its tries', async () => {
  const { closing, job, release } = await closingDuringBuild('close-build-cancel');
  let closed: Promise<void> = Promise.resolve();
  try {
    closed = closing.close();
    const within = await Promise.race([closed.then(() => true), sleep(3000 * SLACK).then(() => false)]);
    assert.ok(within, 'close() still waits for the build');
    assert.equal(await buildWaits(), false, 'the build was not cancelled');
    const tries = (await q('select tries from job where id = $1', [job]))[0].tries;
    assert.equal(tries, 0, 'the stopped try was counted');
    const info = await (await (await engine(DB, { worker: false })).project('close-build-cancel')).job(job);
    assert.equal(info.state, 'queued', `the stopped job shows ${info.state} ${info.phase ?? ''}`);
    assert.equal(info.retry, undefined, 'the stopped job shows a retry');
  } finally {
    await release();
    await closed;
  }
  const next = await engine(DB, SHORT);
  assert.equal((await (await next.project('close-build-cancel')).waitJob(job)).state, 'done');
});

void test('close() with a timeout waits for a build that ends within it', async () => {
  const { closing, job, release } = await closingDuringBuild('close-build-wait');
  let closed: Promise<void> = Promise.resolve();
  try {
    closed = closing.close({ timeout: 60_000 });
    await sleep(300);
  } finally {
    await release();
    await closed;
  }
  assert.equal(await stateOf(job), 'done');
});

const takeWaits = async () =>
  (
    await q(`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'
      and query ~ '^\\s*insert into \\S*lease'`)
  ).length > 0;

// The test locks the lease row of the index name, so the build's take of the name waits in its statement.
void test('close() during a build whose take of its index name waits for a row lock resolves within its timeout', async () => {
  await engine(DB, { worker: false }); // the database, made and initialised
  const closing = create(DB, PLUGINS, SHORT);
  await closing.init();
  const locker = await side().connect();
  let closed: Promise<void> | undefined;
  try {
    const p = await library('close-build-take', closing, 0, obj({ title: str, year: num }));
    const lease = `index:${nameOf(await uidOf('books'), yearSpec)}`;
    await q(`insert into lease values ($1, gen_random_uuid(), now())`, [lease]);
    await locker.query('begin');
    await locker.query('select from lease where name = $1 for update', [lease]);
    await p.patchSchema('main', 'books', [...declareYear]);
    await until('the take waits', takeWaits);
    closed = closing.close({ timeout: 200 });
    const within = await Promise.race([closed.then(() => true), sleep(3000 * SLACK).then(() => false)]);
    assert.ok(within, 'close() still waits for the take');
  } finally {
    await locker.query('rollback').catch(() => undefined);
    locker.release();
    await (closed ?? closing.close());
  }
});

// PostgreSQL does not notice a dead client while its backend waits for a lock: the build of a killed worker goes on, and
// holds its lock on `ver`, which the next build's `drop index concurrently` of the same name waits for.
void test(
  'a build killed with its process leaves no statement running behind the worker that takes the job over',
  {
    todo: "without client_connection_check_interval, a takeover waits behind a dead worker's build until that build ends",
  },
  async () => {
    const idle = await engine(DB, { worker: false });
    const p = await library('close-build-killed', idle, 0, obj({ title: str, year: num }));
    const release = await holdSnapshot();
    const w = spawn(process.execPath, ['--conditions=@revisium/source', '--import', 'tsx', WORKER], {
      stdio: 'inherit',
      env: { ...process.env, PGAPPNAME: CHILD_NAME },
    });
    const dead = `select from pg_stat_activity where datname = current_database() and application_name = $1
      and query ilike 'create index concurrently%'`;
    try {
      await p.patchSchema('main', 'books', [...declareYear], { wait: false });
      await until('the build waits', buildWaits);
      w.kill('SIGKILL');
      await once(w, 'exit');
      await engine(DB, SHORT); // the worker that takes the job over
      await until('the dead build ends', async () => !(await q(dead, [CHILD_NAME])).length, 5_000);
    } finally {
      if (w.exitCode === null && w.signalCode === null) w.kill('SIGKILL');
      await release();
    }
    await until('its build ends', buildsEnded);
  },
);
