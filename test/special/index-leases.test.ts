// Regression and feature tests (counted apart): the leases of index names in jobs, the whole file.
// A job's index work holds the lease of its index name as a partial revert does. Each test runs one engine with a short
// `lease` (renewed every quarter), so its worker runs every job; a held snapshot keeps a build waiting, a lock on `ver`
// a drop.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { closeAll, DB, engine, q, side, sleep, until } from '../harness/db.ts';
import { buildWaits, holdSnapshot, library, nameOf, uidOf, yearSpec } from '../harness/indexes.ts';
import { num, obj, str } from '../dsl/schema.ts';

// Each test's engine closed when it ends: no worker of an earlier test takes a later test's job.
afterEach(closeAll);
const declareYear = [{ op: 'add', path: '/x-indexes', value: [{ fields: [['year']] }] }] as const;
const SHORT = { lease: 1000 };
// The lease `name` lapsed by the test; then, once the holder had time to renew it, another builder's take of it: the
// names taken.
async function lapsedThenTaken(name: string): Promise<unknown[]> {
  assert.equal((await q(`update lease set until = now() where name = $1 returning name`, [name])).length, 1);
  const held = `select from lease where name = $1 and until > clock_timestamp()`;
  await until('renewed, or 2 s past the lapse', async () => (await q(held, [name])).length > 0, 2_000).catch(
    () => undefined,
  );
  return q(
    `insert into lease values ($1, gen_random_uuid(), now() + interval '1 minute')
     on conflict (name) do update set holder = excluded.holder, until = excluded.until
     where lease.until < clock_timestamp() returning name`,
    [name],
  );
}

// Nine calls of another project wait for its branch while a build waits, so every other connection of the engine's pool
// is taken: the attempt renews its leases on the connection it took before it claimed the job.
void test('a build renews the lease of its index name while the rest of the pool waits: another builder cannot take the name', async () => {
  const root = await engine(DB, SHORT);
  const p = await library('build-pool', root, 0, obj({ title: str, year: num }));
  await root.createProject('build-pool-busy', { tables: { notes: obj({ text: str }) } });
  const busy = await root.project('build-pool-busy');
  const lease = `index:${nameOf(await uidOf('books'), yearSpec)}`;
  const release = await holdSnapshot();
  const locker = await side().connect();
  let puts: Promise<unknown>[] = [];
  let taken: unknown[];
  try {
    const { pending } = await p.patchSchema('main', 'books', [...declareYear]);
    assert.equal(pending?.length, 1, 'the build is pending');
    await until('the build waits', buildWaits);
    await locker.query('begin');
    await locker.query(
      `select from branch where name = 'main' and project = (select id from project where name = $1) for update`,
      ['build-pool-busy'],
    );
    puts = Array.from({ length: 9 }, (_, i) => busy.put('main', 'notes', `note-${i}`, { text: 'x' }));
    const waiting = `select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'
      and query not ilike 'create index%'`;
    await until('the calls take the rest of the pool', async () => (await q(waiting)).length >= 8);
    taken = await lapsedThenTaken(lease);
  } finally {
    await locker.query('rollback').catch(() => undefined);
    locker.release();
    await release();
  }
  await Promise.all(puts);
  if (taken.length) await q('delete from lease where name = $1', [lease]); // the worker must not wait past the test
  assert.equal(taken.length, 0, 'another builder took the index name while the build ran');
});

// Nine big writes hold nine of the ten connections of an engine's pool, waiting for a lock on `ver`; each needs one more
// after its commit (fresh statistics). The worker meets a job then: with one connection free it takes none, so the
// writes end once the lock does, and so does the job.
void test('a worker that finds one free connection of the pool takes none: the writes waiting for one end, the job too', async () => {
  const idle = await engine(DB, { worker: false }); // the job stays queued until the test lets the worker take it
  await idle.createProject('pool-pair', { tables: { books: obj({ title: str, year: num }) } });
  await idle.createProject('pool-pair-busy', { tables: { notes: obj({ text: str }) } });
  const p = await idle.project('pool-pair');
  const { job } = await p.patchSchema('main', 'books', [...declareYear], { wait: false });
  await q(`update job set retry_at = now() + interval '1 hour' where id = $1`, [job]);
  const root = await engine(DB, SHORT);
  const busy = await root.project('pool-pair-busy');
  const reader = await side().connect();
  await reader.query('begin');
  await reader.query('lock table ver in share mode');
  const rows = (k: number) => Array.from({ length: 1001 }, (_, i) => ({ id: `n-${k}-${i}`, data: { text: 'x' } }));
  let writes: Promise<unknown> = Promise.resolve();
  try {
    writes = Promise.all(Array.from({ length: 9 }, (_, k) => busy.putMany('main', 'notes', rows(k))));
    const waiting = `select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    await until('nine writes wait', async () => (await q(waiting)).length >= 9);
    const unparked = (
      await q(`update job set retry_at = now() where id = $1 returning clock_timestamp() as at`, [job])
    )[0];
    const picked = `select from pg_stat_activity where datname = current_database() and query ilike '%from job j%'
      and query_start > $1`;
    await until('the worker picks the job', async () => (await q(picked, [unparked.at])).length > 0, 5_000);
  } finally {
    await reader.query('commit');
    reader.release();
  }
  await until(
    'the writes end',
    async () => (await Promise.race([writes.then(() => true), sleep(100)])) === true,
    20_000,
  );
  assert.equal((await p.waitJob(job!)).state, 'done');
});

// A step holds its job row while its lease has lapsed (the test holds the row and stands for that step); another
// worker's claim then skips the job instead of taking the lease and waiting for the row, so the step's renewal at its
// commit waits for nothing: no deadlock.
void test('a claim skips a job whose row a step holds: the step renews its lapsed lease at its commit, no deadlock', async () => {
  const idle = await engine(DB, { worker: false });
  await idle.createProject('claim-order', { tables: { books: obj({ title: str, year: num }) } });
  const p = await idle.project('claim-order');
  const { job } = await p.patchSchema('main', 'books', [...declareYear], { wait: false });
  const holder = (
    await q(`insert into lease values ($1, gen_random_uuid(), now()) returning holder`, [`job:${job}`])
  )[0].holder;
  const deadlocks = async () =>
    (await q('select deadlocks from pg_stat_database where datname = current_database()'))[0].deadlocks;
  const before = await deadlocks();
  const step = await side().connect();
  try {
    await step.query('begin');
    await step.query('select from job where id = $1 for no key update', [job]);
    const started = (await q('select clock_timestamp() as at'))[0].at;
    await engine(DB, SHORT); // a worker
    const claimed = `select from pg_stat_activity where datname = current_database() and query ilike '%insert into%lease%'
      and query_start > $1`;
    await until('the worker tries to claim the job', async () => (await q(claimed, [started])).length > 0, 5_000);
    const renewed = await step.query(
      `update lease set until = now() + interval '1 minute' where holder = $1 returning name`,
      [holder],
    );
    assert.equal(renewed.rowCount, 1, 'the step lost its lease to the claim');
    await step.query('commit');
  } finally {
    await step.query('rollback').catch(() => undefined);
    step.release();
  }
  assert.equal(await deadlocks(), before, 'the claim and the step deadlocked');
  await q('delete from lease where holder = $1', [holder]);
});
