// Regression and feature tests (counted apart): job states, the whole file.
// A job's public state seen at moments a test holds it in: a `gate` plugin waits, inside a job's step, for an advisory
// lock the test holds (at its rows' prepare, or in the switch's hook), so the step's transaction stays open and the job
// shows the state it committed before. Then: cancel of a running job and of a switched one; `upgrade` of two changed
// built-ins is one operation.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import create, { type Engine, type JobInfo, type Op, type Plugin } from '@revisium/engine';
import type { Q, Storage } from '../../src/plugins/authoring.ts';
import { closeAll, DB, engine, PLUGINS, q, side, until } from '../harness/db.ts';
import { blankFile } from '../dsl/actions.ts';
import { formula, link, num, obj, str } from '../dsl/schema.ts';

const draft = { branch: 'main', at: 'draft' } as const;
const ADD_PAGES: Op[] = [{ table: 'books', op: 'add', path: ['pages'], schema: num, default: 0 }];
const BRANCH_LOCK = 17; // store/locks.ts: a branch's writers and its fence
const SCAN_GATE = 61_001,
  SWITCH_GATE = 61_002;
const opened: Engine[] = [];
const held: (() => Promise<void>)[] = []; // a failed test's gates, let go before the engines close
// Each test's engines and side connections closed when it ends (else every test's stay open until the file ends).
afterEach(async () => {
  for (const release of held.splice(0)) await release().catch(() => undefined);
  for (const e of opened.splice(0)) await e.close();
  await closeAll();
});

const waitAtGate = (c: Q, gate: number) => c.query('select pg_advisory_xact_lock_shared($1)', [gate]);
const GATE: Storage<Q> = {
  name: 'gate',
  format: 1,
  ddl: 'create table gate_unused (x int)',
  open: (c: Q) => c,
  switched: (c) => waitAtGate(c, SWITCH_GATE).then(() => undefined),
};
const gatePlugin: Plugin = {
  keyword: 'x-gate',
  storage: GATE,
  async prepare(ctx, e) {
    if (ctx.job && e.kind === 'rows') await waitAtGate(ctx.own(GATE), SCAN_GATE);
  },
};

// The library over its own database: books with two rows committed, the gate plugin on, its worker running.
async function library(name: string) {
  const url = `${DB}_${name}`;
  await engine(url, { worker: false });
  const e = create(url, [...PLUGINS, gatePlugin]);
  opened.push(e);
  await e.init();
  await e.createTable('main', 'books', obj({ title: str }));
  await e.putMany('main', 'books', [
    { id: 'war-and-peace', data: { title: 'War and Peace' } },
    { id: 'anna-karenina', data: { title: 'Anna Karenina' } },
  ]);
  await e.commit('main');
  return { e, url };
}
// A side transaction holding these advisory locks (`[key]` or `[class, key]`, shared or not); `release` commits it.
async function holding(url: string, locks: { key: number[]; shared?: boolean }[]) {
  const c = await side(url).connect();
  await c.query('begin');
  const taken = (async () => {
    for (const l of locks)
      await c.query(
        `select pg_advisory_xact_lock${l.shared ? '_shared' : ''}(${l.key.map((_, i) => `$${i + 1}`)})`,
        l.key,
      );
  })();
  let open = true;
  const release = async () => {
    if (!open) return;
    open = false;
    await taken;
    await c.query('commit');
    c.release();
  };
  held.push(release);
  return { taken, release };
}
// How many calls wait for a row another transaction locked (it waited for a fixed 200 ms before: lost under load).
const rowWaiters = async (url: string) =>
  (
    await q(
      `select from pg_stat_activity where datname = current_database() and wait_event in ('transactionid', 'tuple')`,
      [],
      url,
    )
  ).length;
// How many lock requests wait (`waiting`: at least so many).
const waiters = async (url: string, waiting: number) =>
  until(`${waiting} waiting for a lock`, async () => {
    const here = 'database = (select oid from pg_database where datname = current_database())';
    const rows = await q(`select from pg_locks where locktype = 'advisory' and not granted and ${here}`, [], url);
    return rows.length >= waiting;
  });
const stateOf = (j: JobInfo) => (j.phase ? `${j.state} ${j.phase}` : j.state);
const titles = async (e: Engine) => (await e.list(draft, 'books')).items.map((r) => r.data);

void test('a job waiting in its scan reads running scan; cancelled there, it ends cancelled; run again, done', async () => {
  const { e, url } = await library('jobs_scan');
  const gate = await holding(url, [{ key: [SCAN_GATE] }]);
  await gate.taken;
  const { job } = await e.migrate('main', ADD_PAGES, { wait: false });
  await waiters(url, 1); // the job's step waits at the gate
  assert.equal(stateOf(await e.job(job!)), 'running scan');
  const cancelling = e.cancelJob(job!); // it waits for the step's transaction
  await until('the cancel waits for the job row', async () => (await rowWaiters(url)) > 0);
  await gate.release();
  assert.ok(['running clean', 'cancelled'].includes(stateOf(await cancelling)), 'cancelled while it ran');
  await assert.rejects(e.waitJob(job!), { code: 'cancelled' });
  assert.deepEqual(await titles(e), [{ title: 'Anna Karenina' }, { title: 'War and Peace' }]);
  const again = await e.migrate('main', ADD_PAGES);
  assert.equal(stateOf(await e.job(again.job!)), 'done');
  assert.deepEqual(await titles(e), [
    { title: 'Anna Karenina', pages: 0 },
    { title: 'War and Peace', pages: 0 },
  ]);
});

void test('a switched job reads running sweep; a cancel then returns it and it finishes done', async () => {
  const { e, url } = await library('jobs_switch');
  const [{ id: branch }] = await q("select id from branch where name = 'main'", [], url);
  const gate = await holding(url, [{ key: [SWITCH_GATE] }]);
  await gate.taken;
  const { job } = await e.migrate('main', ADD_PAGES, { wait: false });
  await waiters(url, 1); // the switch's hook waits at the gate, the branch fenced
  const fence = await holding(url, [{ key: [BRANCH_LOCK, Number(branch)], shared: true }]); // the sweep's fence waits for it
  await waiters(url, 2);
  await gate.release();
  await fence.taken; // granted when the switch committed: the sweep waits for it
  assert.equal(stateOf(await e.job(job!)), 'running sweep');
  assert.equal(stateOf(await e.cancelJob(job!)), 'running sweep', 'past its switch a cancel returns it as it is');
  await fence.release();
  assert.equal(stateOf(await e.waitJob(job!)), 'done');
  assert.deepEqual(await titles(e), [
    { title: 'Anna Karenina', pages: 0 },
    { title: 'War and Peace', pages: 0 },
  ]);
});

// A built-in `Rating` at a release's version: v2 adds `votes`.
const rating = (version: number): Plugin => ({
  keyword: 'x-rating',
  builtins: {
    'builtin:Rating': {
      'x-definition': { version },
      'x-id': 'rating',
      type: 'object',
      additionalProperties: false,
      required: version > 1 ? ['stars', 'votes'] : ['stars'],
      properties: {
        stars: { type: 'integer', default: 0, 'x-id': 'rating.stars' },
        ...(version > 1 && { votes: { type: 'integer', default: 0, 'x-id': 'rating.votes' } }),
      },
    },
  },
});

void test('upgrade of two changed built-ins is one job: both at the new versions, one operation; kinds stay as they are', async () => {
  const { files, filesPlugin } = await import('@revisium/engine');
  const url = `${DB}_jobs_upgrade`;
  await engine(url, { worker: false });
  const older = create(url, [...PLUGINS.map((x) => (x === files ? filesPlugin(1) : x)), rating(1)], { worker: false });
  await older.init();
  await older.createProject('studio');
  const studio = await older.project('studio');
  const cover = { fileId: 'cover-1', status: 'pending', url: '' };
  const book = {
    cover: { $ref: 'builtin:File' },
    rating: { $ref: 'builtin:Rating' },
    by: link('authors'),
    n: formula('1'),
  };
  await studio.createTable('main', 'authors', obj({ name: str })); // kinds (unified refs 2): never saved, not upgraded
  await studio.put('main', 'authors', 'leo', { name: 'Leo' });
  await studio.createTable('main', 'covers', obj(book));
  await studio.put('main', 'covers', 'war-and-peace', { cover, rating: { stars: 5 }, by: 'leo', n: 0 });
  await older.close();
  const root = create(url, [...PLUGINS, rating(2)]);
  opened.push(root);
  const now = await root.project('studio');
  const upgraded = await now.upgrade('main');
  assert.ok(upgraded.job && upgraded.done, 'one job, waited for');
  const finished = (await now.jobs('main', { finished: true })).items.filter((j) => j.kind === 'upgrade');
  assert.deepEqual(
    finished.map((j) => j.job),
    [upgraded.job],
  );
  const versions = (await now.definitions(draft)).filter((d) => ['builtin:File', 'builtin:Rating'].includes(d.name));
  assert.deepEqual(
    versions.map((d) => (d.schema as any)['x-definition'].version),
    [3, 2],
  );
  assert.deepEqual((await now.get(draft, 'covers', 'war-and-peace'))?.data, {
    cover: { ...cover, ...blankFile },
    rating: { stars: 5, votes: 0 },
    by: 'leo',
    n: 1,
  });
  assert.deepEqual(await now.upgrade('main'), { done: true }, 'nothing changed: no job');
  const steps = async (table: string) => (await now.history(draft, table)).items[0].log?.map((l) => l.g);
  assert.deepEqual(await steps('covers'), ['builtin:File@3 builtin:Rating@2'], 'the step is named by the built-ins');
});

// A step kind is never failed. Here every step of a squash fails (a trigger refuses its save, which resets the tries):
// its operation shows how many tries failed in a row and the last error, and the wait before the next try stops growing
// at 60 s. Once a step passes, the job ends done and shows no retry.
void test('a step kind failing every try retries: its operation shows the tries and the last error; the back-off stops at 60 s', async () => {
  const { e, url } = await library('jobs_retry');
  await q(
    `create function refuse_squash() returns trigger language plpgsql as $$ begin raise exception 'no squash saved'; end $$;
    create trigger refuse_squash before update on job for each row
      when (new.kind = 'squash' and old.tries > 0 and new.tries = 0) execute function refuse_squash()`,
    [],
    url,
  );
  const { job } = await e.squash('main', { policy: { keepLast: 1 }, wait: false });
  const retry = async () => (await e.job(job!)).retry;
  const stored = async () => (await q('select retry from job where id = $1', [job], url))[0].retry;
  await until('a try failed', async () => (await stored())?.count === 1);
  const error = { code: 'internal', message: 'no squash saved', subjects: [] };
  assert.deepEqual(await retry(), { count: 1, error }, 'the operation shows the retry');
  const listed = (await e.jobs('main')).items.find((j) => j.job === job);
  assert.deepEqual([listed?.state, listed?.retry], ['running', { count: 1, error }]);
  await q('update job set tries = 100, retry_at = now() where id = $1', [job], url); // a hundred tries failed so far
  await until('the next try failed', async () => (await stored())?.count === 101);
  const [{ wait }] = await q(
    'select extract(epoch from retry_at - now())::float as wait from job where id = $1',
    [job],
    url,
  );
  assert.ok(wait > 50 && wait <= 60, `the next try in ${wait} s`);
  await q('drop trigger refuse_squash on job; drop function refuse_squash', [], url);
  await q('update job set retry_at = now() where id = $1', [job], url);
  const done = await e.waitJob(job!);
  assert.deepEqual([done.state, done.retry, done.error], ['done', undefined, undefined]);
});

// An error that is not a refusal is retried; the third failed try fails the job. A plugin throws in every step of a
// `patchMany` job; it counts how often it was asked.
void test('a Draft job whose step throws a non-refusal is tried 3 times, then fails', async () => {
  let tries = 0;
  const failing: Plugin = {
    keyword: 'x-failing',
    async prepare(ctx, e) {
      if (ctx.job && e.kind === 'rows') throw new Error(`try ${++tries} failed`);
    },
  };
  const url = `${DB}_jobs_tries`;
  await engine(url, { worker: false });
  const e = create(url, [...PLUGINS, failing]);
  opened.push(e);
  await e.init();
  await e.createTable('main', 'flags', obj({ on: { type: 'boolean' } }));
  const ids = Array.from({ length: 501 }, (_, i) => `flag-${i}`); // over 500: a job
  await e.putMany(
    'main',
    'flags',
    ids.map((id) => ({ id, data: { on: false } })),
  );
  const op = await e.patchMany('main', 'flags', { ids }, [{ op: 'replace', path: '/on', value: true }], {
    wait: false,
  });
  await assert.rejects(e.waitJob(op.job!), { message: 'try 3 failed' });
  assert.equal(tries, 3);
  assert.deepEqual([(await e.job(op.job!)).state, (await e.job(op.job!)).error?.code], ['failed', 'internal']);
});

// Upkeep and index builds guard nothing. With the worker off they stay queued: a commit and a revert pass meanwhile; a
// squash and an index build cannot be cancelled; the seal every commit queues is not listed by `jobs`.
void test('a queued squash, seal and index build refuse no commit or partial revert; the squash and the build cannot be cancelled', async () => {
  const url = `${DB}_jobs_upkeep`;
  const e = await engine(url, { worker: false });
  await e.createTable('main', 'books', obj({ title: str }));
  await e.put('main', 'books', 'war-and-peace', { title: 'War and Peace' });
  await e.commit('main');
  const squash = await e.squash('main', { policy: { keepLast: 1 }, wait: false });
  const { pending } = await e.createTable('main', 'shelves', {
    ...obj({ floor: num }),
    'x-indexes': [{ fields: [['floor']] }],
  });
  const listed = async () => (await e.jobs('main')).items.map((j) => j.kind).sort();
  assert.deepEqual(await listed(), ['index', 'squash']);
  await e.put('main', 'books', 'anna-karenina', { title: 'Anna Karenina' });
  await e.commit('main');
  await e.put('main', 'books', 'the-idiot', { title: 'The Idiot' });
  await e.revert('main', { select: [{ table: 'books', id: 'the-idiot' }] }); // a full revert is a job of its own
  const seals = await q(`select from job where kind = 'seal' and state = 'new'`, [], url);
  assert.ok(seals.length > 0, 'a seal is queued');
  assert.deepEqual(await listed(), ['index', 'squash'], 'seals are not listed');
  await assert.rejects(e.cancelJob(squash.job!), { code: 'unsupported' });
  await assert.rejects(e.cancelJob(pending![0]), { code: 'unsupported' });
});
