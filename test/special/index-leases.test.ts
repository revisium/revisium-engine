// Regression and feature tests (counted apart): the leases of index names in jobs, the whole file.
// A job's index work holds the lease of its index name as a partial revert does. Each test runs one engine with a short
// `lease` (renewed every quarter), so its worker runs every job; a held snapshot keeps a build waiting, a lock on `ver`
// a drop.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import pg from 'pg';
import { closeAll, DB, engine, q, side, SIDE, sleep, until } from '../harness/db.ts';
import {
  buildWaits,
  dropsHeld,
  dropWaits,
  holdSnapshot,
  indexesOf,
  library,
  nameOf,
  uidOf,
  yearSpec,
} from '../harness/indexes.ts';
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

// The error a failed try of `job` left for its retry, read before the retry passes and clears it.
async function retriedWith(job: string): Promise<string> {
  return (await retryOf(job)).message;
}
// The retry a failed try of `job` left: its error and the tries it counts.
async function retryOf(job: string): Promise<{ message: string; count: number }> {
  const retried = `select retry -> 'error' ->> 'message' as message, (retry ->> 'count')::int as count
    from job where id = $1 and retry is not null`;
  let rows: { message: string; count: number }[] = [];
  await until('the job is retried', async () => (rows = await q(retried, [job])).length > 0, 5_000);
  return rows[0];
}
const buildsEnded = async () => !(await q(`select from job where kind = 'index' and state = 'new'`)).length;
const takenByAnother = (names: string[]) =>
  q('update lease set holder = gen_random_uuid() where name = any($1)', [names]);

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

// Eight calls of another project wait for its branch, so the worker's two connections are the last of the engine's ten.
// A migration's sweep registers the indexes of its tables on the worker's own connection: the job ends while the calls
// wait.
void test('a sweep registers its indexes on the worker connection: the job ends while the rest of the pool waits', async () => {
  const idle = await engine(DB, { worker: false }); // the job stays queued until the test lets the worker take it
  await idle.createProject('declare-pair', { tables: { books: obj({ title: str, year: num }) } });
  await idle.createProject('declare-pair-busy', { tables: { notes: obj({ text: str }) } });
  const p = await idle.project('declare-pair');
  const { job } = await p.patchSchema('main', 'books', [...declareYear], { wait: false });
  await q(`update job set retry_at = now() + interval '1 hour' where id = $1`, [job]);
  const busy = await (await engine(DB)).project('declare-pair-busy');
  await until('the builds of earlier tests end', buildsEnded); // a build would wait for the locker's snapshot
  const locker = await side().connect();
  let puts: Promise<unknown>[] = [];
  let state: string;
  try {
    await locker.query('begin');
    await locker.query(
      `select from branch where name = 'main' and project = (select id from project where name = $1) for update`,
      ['declare-pair-busy'],
    );
    puts = Array.from({ length: 8 }, (_, i) => busy.put('main', 'notes', `note-${i}`, { text: 'x' }));
    const waiting = `select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    await until('the calls take the rest of the pool', async () => (await q(waiting)).length >= 8);
    await q(`update job set retry_at = now() where id = $1`, [job]);
    const ended = `select state from job where id = $1 and state not in ('new', 'run', 'sweep')`;
    await until('the job ends', async () => (await q(ended, [job])).length > 0, 10_000).catch(() => undefined);
    state = (await q('select state from job where id = $1', [job]))[0].state;
  } finally {
    await locker.query('rollback').catch(() => undefined);
    locker.release();
  }
  await Promise.all(puts);
  await until('its build ends', buildsEnded); // before the next test holds a snapshot
  assert.equal(state, 'done', 'the job waited for a third connection');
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
  await p.waitJob(job!);
  await until('its build ends', buildsEnded); // before the next test holds a snapshot
});

// Another holder takes the lease of the index name while the build waits: the build is cancelled, the job retried with
// the loss, and the retry builds the index once the other holder's lease lapses. Statements of other clients that run
// meanwhile end unharmed: through a transaction-mode pooler (POOLER_URL) a backend serves many clients, so the cancel
// names the work client's connection, not a backend.
void test('a build whose index name another holder takes is cancelled, and no other statement; retried, then built', async () => {
  const p = await library('build-lost', await engine(DB, SHORT), 0, obj({ title: str, year: num }));
  const lease = `index:${nameOf(await uidOf('books'), yearSpec)}`;
  const release = await holdSnapshot();
  const others = new pg.Pool({ connectionString: DB, max: 4 });
  let job: string;
  let error: string;
  try {
    [job] = (await p.patchSchema('main', 'books', [...declareYear])).pending!;
    await until('the build waits', buildWaits);
    const sleeping = Promise.all([1, 2, 3, 4].map(() => others.query('select pg_sleep(2)')));
    await takenByAnother([lease]);
    error = await retriedWith(job);
    assert.equal(await buildWaits(), false, 'the build was not cancelled');
    await sleeping;
  } finally {
    await release();
    await others.end();
  }
  assert.equal(error, `the lease ${lease} was lost`);
  assert.equal((await p.waitJob(job)).state, 'done');
});

// The renewal's connection (the one that renewed after the build began) is terminated while the build waits: the build
// is cancelled, the job retried with the renewal's error, and the retry builds the index. A pooler keeps a client whose
// idle backend is terminated, so the test runs on a direct connection only.
void test(
  'a build whose lease renewal fails is cancelled and retried with the renewal error, then built',
  { skip: DB !== SIDE && 'the engine goes through a pooler' },
  async () => {
    const p = await library('build-renewal', await engine(DB, SHORT), 0, obj({ title: str, year: num }));
    const release = await holdSnapshot();
    let job: string;
    let error: string;
    try {
      [job] = (await p.patchSchema('main', 'books', [...declareYear])).pending!;
      await until('the build waits', buildWaits);
      const renewer = `select pg_terminate_backend(pid) from pg_stat_activity
        where datname = current_database() and state = 'idle' and query ~ '^\\s*update \\S*lease\\S* set until'
          and query_start > (select query_start from pg_stat_activity
            where datname = current_database() and query ilike 'create index concurrently%')`;
      await until('the renewal connection is terminated', async () => (await q(renewer)).length > 0, 2_000);
      error = await retriedWith(job);
      assert.equal(await buildWaits(), false, 'the build was not cancelled');
    } finally {
      await release();
    }
    assert.doesNotMatch(error, /was lost/);
    assert.equal((await p.waitJob(job)).state, 'done');
  },
);

// A full revert drops the indexes of the table created in its Draft after its last page. Another holder takes the lease
// of an index name while the drop waits: the drop is cancelled, the job retried with the loss and the entry kept; the
// retry drops the index once the other holder's lease lapses.
void test('a revert whose index name another holder takes cancels its drop and keeps the entry; the retry drops it', async () => {
  const p = await library('revert-job-lost', await engine(DB, SHORT));
  const { names, built, registered } = await indexesOf('books');
  const release = await dropsHeld();
  const { job } = await p.revert('main', { wait: false });
  let error: string;
  try {
    await until('the drop waits for the lock', dropWaits);
    await takenByAnother(names.map((n) => `index:${n}`));
    const retry = await retryOf(job!);
    error = retry.message;
    assert.ok(retry.count >= 1, 'the failed try was not counted');
    assert.equal(await dropWaits(), false, 'the drop was not cancelled');
    assert.equal(await registered(), names.length, 'the entry of the lost name was removed');
  } finally {
    await release();
  }
  assert.match(error, /^the lease index:ix_\w+ was lost$/);
  await p.waitJob(job!);
  assert.equal(await built(), 0, 'an index of the reverted table is left');
  assert.equal(await registered(), 0, 'a registry entry of the reverted table is left');
});

// A long `lease` renews only every 15 s: the drop ends before a renewal finds the name with another holder, and the
// statement that removes the entry finds it.
void test('a revert whose drop ends after another holder took the index name keeps the entry; the retry removes it', async () => {
  const p = await library('revert-job-guarded', await engine(DB, { lease: 60_000 }));
  const { names, built, registered } = await indexesOf('books');
  const leases = names.map((n) => `index:${n}`);
  const release = await dropsHeld();
  const { job } = await p.revert('main', { wait: false });
  try {
    await until('the drop waits for the lock', dropWaits);
    await takenByAnother(leases);
  } finally {
    await release();
  }
  assert.match(await retriedWith(job!), /^the lease index:ix_\w+ was lost$/);
  assert.equal(await built(), 0, 'the drop did not end');
  assert.equal(await registered(), names.length, 'the entry was removed under another holder');
  await q('delete from lease where name = any($1)', [leases]);
  await p.waitJob(job!);
  assert.equal(await registered(), 0, 'the retry left the entry');
});

// Fencing: what publishes or removes index or job state checks its lease in the transaction that writes it, so it holds
// without a cancel. A long `lease` renews only every 15 s: the work ends before a renewal finds the loss.

// Another worker takes the job's lease while the build waits; the build ends, and its job is not ended by the attempt
// that lost it. The job ends once its lease is free again.
void test('an attempt that lost its job lease during a build does not end the job', async () => {
  const p = await library('build-job-lost', await engine(DB, { lease: 60_000 }), 0, obj({ title: str, year: num }));
  const name = nameOf(await uidOf('books'), yearSpec);
  const release = await holdSnapshot();
  let job: string;
  try {
    [job] = (await p.patchSchema('main', 'books', [...declareYear])).pending!;
    await until('the build waits', buildWaits);
    await takenByAnother([`job:${job}`]);
  } finally {
    await release();
  }
  await until('the build is ready', async () => (await q('select from idx where name = $1 and ready', [name])).length);
  await until(
    'the attempt ends',
    async () => (await q('select from lease where name = $1', [`index:${name}`])).length === 0,
  );
  assert.equal(
    (await q('select state from job where id = $1', [job]))[0].state,
    'new',
    'the lost attempt ended the job',
  );
  await q('delete from lease where name = $1', [`job:${job}`]);
  assert.equal((await p.waitJob(job)).state, 'done');
});

// Another holder takes the lease of the index name while the build waits; the build ends, and the entry is not marked
// ready under the other holder. The retry marks it once the name is free again.
void test('a build that ends after another holder took its index name does not mark the entry ready', async () => {
  const p = await library('build-name-fenced', await engine(DB, { lease: 60_000 }), 0, obj({ title: str, year: num }));
  const name = nameOf(await uidOf('books'), yearSpec);
  const release = await holdSnapshot();
  let job: string;
  try {
    [job] = (await p.patchSchema('main', 'books', [...declareYear])).pending!;
    await until('the build waits', buildWaits);
    await takenByAnother([`index:${name}`]);
  } finally {
    await release();
  }
  assert.match(await retriedWith(job), /^the lease index:ix_\w+ was lost$/);
  assert.equal((await q('select from idx where name = $1 and ready', [name])).length, 0, 'marked ready');
  await q('delete from lease where name = $1', [`index:${name}`]);
  assert.equal((await p.waitJob(job)).state, 'done');
});

// A purge drops an index per step after its commit. Another holder takes the index names while a drop waits: the drop
// is cancelled, its entry kept, and the failed try is counted and shown (the step's commit clears neither the tries nor
// the retry, a drop's success does), so its retries back off. The retry's drop waits too, the retry still shown;
// released, the purge drops both indexes and their entries, and ends.
void test('a purge whose index drop fails counts and shows the try until a drop succeeds; the purge ends', async () => {
  const p = await library('purge-drop-lost', await engine(DB, SHORT));
  await p.commit('main');
  await p.fork('side', { branch: 'main', at: 'head' });
  await p.createTable('side', 'notes', obj({ text: str, year: num }));
  const both = [{ fields: [['year']] }, { fields: [['text']] }];
  const [build] = (await p.patchSchema('side', 'notes', [{ op: 'add', path: '/x-indexes', value: both }])).pending!;
  await p.waitJob(build);
  const { names, built, registered } = await indexesOf('notes');
  const leases = names.map((n) => `index:${n}`);
  await p.deleteBranch('side');
  const release = await dropsHeld();
  let retry: { message: string; count: number };
  let shown: unknown;
  let job: string;
  try {
    job = (await p.purgeBranch('side', { wait: false })).job!;
    await until('the drop waits for the lock', dropWaits);
    await takenByAnother(leases);
    retry = await retryOf(job);
    const retried = `select from lease n join lease j on j.holder = n.holder where n.name = any($1) and j.name = $2`;
    const again = async () => (await q(retried, [leases, `job:${job}`])).length > 0 && (await dropWaits());
    await until("the retry's drop waits", again, 5_000);
    shown = (await q('select retry from job where id = $1', [job]))[0].retry;
  } finally {
    await release();
  }
  assert.match(retry.message, /^the lease index:ix_\w+ was lost$/);
  assert.ok(retry.count >= 1, 'the failed try was not counted');
  assert.ok(shown, 'the retry was cleared before its drop succeeded');
  await until('the purge ends', async () => !(await q('select from job where id = $1', [job])).length, 20_000);
  assert.equal(await registered(), 0, 'an entry is left');
  assert.equal(await built(), 0, 'an index is left');
});

// A purge picks an orphan entry, then waits for its index name (another holder has it); meanwhile the table's catalog
// version comes back (as an import restores a table of the same uid). Holding the name, the purge locks the entry and
// finds the table there again: it keeps the entry and the index.
void test('a purge whose orphan table comes back before it holds the index name keeps the entry and the index', async () => {
  const p = await library('purge-restored', await engine(DB, SHORT));
  await p.commit('main');
  await p.fork('side', { branch: 'main', at: 'head' });
  await p.createTable('side', 'notes', obj({ text: str, year: num }));
  const uid = await uidOf('notes');
  const name = nameOf(uid, yearSpec);
  const [build] = (await p.patchSchema('side', 'notes', [...declareYear])).pending!;
  await p.waitJob(build);
  const catalog = await q('select to_jsonb(v) as v from ver v where uid = $1', [uid]);
  await p.deleteBranch('side');
  await q(`insert into lease values ($1, gen_random_uuid(), now() + interval '1 hour')`, [`index:${name}`]);
  const { job } = await p.purgeBranch('side', { wait: false });
  const picked = `select from job where id = $1 and (plan ->> 'indexes')::boolean`;
  await until('the purge looks for orphans', async () => (await q(picked, [job])).length > 0);
  await sleep(500); // its next step picks the orphan and waits for the name
  for (const { v } of catalog) await q('insert into ver select * from jsonb_populate_record(null::ver, $1)', [v]);
  await q('delete from lease where name = $1', [`index:${name}`]);
  await until('the purge ends', async () => !(await q('select from job where id = $1', [job])).length, 20_000);
  assert.equal((await q('select from idx where name = $1', [name])).length, 1, 'the entry was removed');
  assert.equal((await q('select to_regclass($1) as r', [name]))[0].r, name, 'the index was dropped');
});

// A drop that died between removing an entry and its index leaves a valid index of the name (here one on another
// column). A build of the entry registered again rebuilds over it.
void test('a build over a valid index of its name whose entry is not ready rebuilds it', async () => {
  const p = await library('build-over-valid', await engine(DB, SHORT));
  const name = nameOf(await uidOf('books'), yearSpec);
  await q(`create index ${name} on ver (seq)`);
  const [job] = (await p.patchSchema('main', 'books', [...declareYear])).pending!;
  assert.equal((await p.waitJob(job)).state, 'done');
  const [{ def }] = await q('select pg_get_indexdef(to_regclass($1)) as def', [name]);
  assert.match(def, /year/, 'the index of another column was kept');
});

// The lease of the index name lapses unrenewed while the build waits (a long `lease` renews every 15 s), no other
// holder taking it: the build ends, cannot mark its entry ready, and drops what it built; the retry builds it again.
void test('a build that cannot mark its entry ready drops what it built when no other holder took the name', async () => {
  const p = await library('build-unmarked', await engine(DB, { lease: 60_000 }), 0, obj({ title: str, year: num }));
  const name = nameOf(await uidOf('books'), yearSpec);
  const release = await holdSnapshot();
  let job: string;
  try {
    [job] = (await p.patchSchema('main', 'books', [...declareYear])).pending!;
    await until('the build waits', buildWaits);
    await q(`update lease set until = now() - interval '1 second' where name = $1`, [`index:${name}`]);
  } finally {
    await release();
  }
  assert.match(await retriedWith(job), /^the lease index:ix_\w+ was lost$/);
  assert.equal((await q('select to_regclass($1) as r', [name]))[0].r, null, 'the unmarked build kept its index');
  assert.equal((await p.waitJob(job)).state, 'done');
  assert.equal((await q('select to_regclass($1) as r', [name]))[0].r, name, 'the retry did not build it');
});

// Nine calls of another project wait for its branch, so one connection of the engine's ten is left. `ensureIndex`
// registers its index on its transaction's connection only: the registration commits while the calls wait.
void test('ensureIndex registers on its own transaction connection: it commits while the rest of the pool waits', async () => {
  const root = await engine(DB, SHORT);
  const p = await library('ensure-pool', root);
  await root.createProject('ensure-pool-busy', { tables: { notes: obj({ text: str }) } });
  const busy = await root.project('ensure-pool-busy');
  await until('the builds of earlier tests end', buildsEnded);
  const name = nameOf(await uidOf('books'), yearSpec);
  const locker = await side().connect();
  let puts: Promise<unknown>[] = [];
  let ensured: Promise<unknown> = Promise.resolve();
  let registered: number;
  try {
    await locker.query('begin');
    await locker.query(
      `select from branch where name = 'main' and project = (select id from project where name = $1) for update`,
      ['ensure-pool-busy'],
    );
    puts = Array.from({ length: 9 }, (_, i) => busy.put('main', 'notes', `note-${i}`, { text: 'x' }));
    const waiting = `select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    await until('the calls take the rest of the pool', async () => (await q(waiting)).length >= 9);
    ensured = p.ensureIndex('books', ['year']);
    const entry = async () => (await q('select from idx where name = $1', [name])).length > 0;
    await until('the entry commits', entry, 5_000).catch(() => undefined);
    registered = (await q('select from idx where name = $1', [name])).length;
  } finally {
    await locker.query('rollback').catch(() => undefined);
    locker.release();
  }
  await Promise.all([...puts, ensured]);
  await until('its build ends', buildsEnded);
  assert.equal(registered, 1, 'the registration waited for a second connection');
});

// A merge holds its branch row and then waits for a registry entry. `ensureIndex` of a table whose entry is not ready
// (and has no job) queues a job, which needs a key-share lock on the branch: taken before the entry, so the two wait in
// one order, no deadlock.
void test('ensureIndex takes its branch lock before the entry: a merge holding the branch and then the entry does not deadlock', async () => {
  const p = await library('ensure-merge', await engine(DB, SHORT));
  const name = nameOf(await uidOf('books'), yearSpec);
  await p.ensureIndex('books', ['year']);
  await q('update idx set ready = false where name = $1', [name]);
  const deadlocks = async () =>
    Number((await q('select deadlocks from pg_stat_database where datname = current_database()'))[0].deadlocks);
  const before = await deadlocks();
  const merge = await side().connect();
  let ensured: Promise<unknown> = Promise.resolve();
  try {
    await merge.query('begin');
    await merge.query(
      `select from branch where name = 'main' and project = (select id from project where name = $1) for update`,
      ['ensure-merge'],
    );
    ensured = p.ensureIndex('books', ['year']).catch((e: Error) => e);
    await sleep(500); // the call reaches its lock waits
    await merge.query('select from idx where name = $1 for update', [name]);
    await merge.query('commit');
  } finally {
    await merge.query('rollback').catch(() => undefined);
    merge.release();
  }
  const out = await ensured;
  await until('its build ends', buildsEnded);
  assert.ok(!(out instanceof Error), `the call failed: ${String(out)}`);
  assert.equal(await deadlocks(), before, 'the call and the merge deadlocked');
});

// A unique index on another table of the schema holds the generated name. The build drops nothing of it: it fails, as
// when a table holds the name, and the unique index stays.
void test('a build whose name a unique index of another table holds fails and leaves that index', async () => {
  const p = await library('build-collision', await engine(DB, SHORT));
  const name = nameOf(await uidOf('books'), yearSpec);
  await q(`create unique index ${name} on lease (name)`);
  try {
    const [job] = (await p.patchSchema('main', 'books', [...declareYear])).pending!;
    const ended = await p.waitJob(job).then(
      () => 'done',
      (e: Error) => e.message,
    );
    assert.match(ended, /the name is taken/);
    const [index] = await q(
      `select indisunique as unique, indrelid = 'lease'::regclass as on_lease from pg_index where indexrelid = to_regclass($1)`,
      [name],
    );
    assert.deepEqual(index, { unique: true, on_lease: true }, 'the unique index of the name was dropped');
  } finally {
    await q(`drop index if exists ${name}`);
  }
});
