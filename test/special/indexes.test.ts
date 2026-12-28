// Index builds: what a build waits for and what it leaves, read from the registry (`idx`), the job rows,
// pg_index and the statistics of the physical index. A held snapshot keeps `create index concurrently` waiting.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { after, test } from 'node:test';
import type { Admin, IndexInfo, Project } from '@revisium/engine';
import { closeAll, DB, engine, q, side, SLACK, sleep, until } from '../harness/db.ts';
import { link, num, obj, str } from '../dsl/schema.ts';

after(closeAll);
const draft = { branch: 'main', at: 'draft' } as const;
const books = obj({ title: str, year: num, author: link('authors') });
const yearSpec = { kind: 'ordered', fields: [{ path: 'year', type: 'number' }] };
// The physical name of an index: a hash of its table uid and its spec (docs/architecture/storage.md).
const nameOf = (uid: string, spec: object) =>
  `ix_${createHash('md5')
    .update(uid + JSON.stringify(spec))
    .digest('hex')}`;
const uidOf = async (table: string) =>
  (
    await q(
      `select uid from ver where tbl = '00000000-0000-0000-0000-000000000000' and id = $1 order by seq desc limit 1`,
      [table],
    )
  )[0]?.uid; // undefined until the table is saved
const stateOf = async (p: Project, table: string) =>
  (await p.indexes(draft, table)).find((i) => 'fields' in i && !i.implicit && i.fields[0][0] === 'year')?.state;
// fn holds within ms (times SLACK); false when it never does (a refusal of the proof, not a timeout).
async function within(ms: number, fn: () => Promise<unknown>) {
  for (const end = Date.now() + ms * SLACK; Date.now() < end; await sleep(100)) if (await fn()) return true;
  return false;
}
async function holdSnapshot() {
  const c = await side().connect();
  await c.query('begin isolation level repeatable read');
  await c.query('select 1');
  return async () => (await c.query('commit'), c.release());
}
async function library(name: string, root?: Admin, rows = 0, schema: object = books): Promise<Project> {
  root ??= await engine();
  await root.createProject(name, { tables: { authors: obj({ name: str }) } });
  const p = await root.project(name);
  await p.put('main', 'authors', 'tolstoy', { name: 'Leo Tolstoy' });
  const { pending } = await p.createTable('main', 'books', schema);
  for (const id of pending ?? []) await p.waitJob(id); // its link index: built before the test holds a snapshot
  for (let i = 0; i < rows; i += 1000)
    await p.putMany(
      'main',
      'books',
      Array.from({ length: 1000 }, (_, k) => ({
        id: `book-${i + k}`,
        data: { title: `Book ${i + k}`, year: 1800 + ((i + k) % 200), author: 'tolstoy' },
      })),
    );
  return p;
}

void test('builds wait outside the branch order and the guards: two declarations of one table join one job; a build runs while an earlier job of its branch is parked', async () => {
  const idle = await engine(DB, { worker: false });
  const p = await library('queued', idle, 0, obj({ title: str, year: num })); // a link would wait for its build
  const declarations = Promise.all([p.ensureIndex('books', ['year']), p.ensureIndex('books', ['title'])]);
  await until(
    'both registered',
    async () => (await q('select from idx where tbl = $1', [await uidOf('books')])).length >= 2,
  );
  const jobs = await q(`select from job where kind = 'index' and state = 'new' and $1 = any(tables)`, [
    await uidOf('books'),
  ]);
  assert.equal(jobs.length, 1, 'one unfinished build job per table');
  const { job: parked } = await p.migrate(
    'main',
    [{ table: 'authors', op: 'add', path: ['born'], schema: num, default: 0 }],
    { wait: false },
  );
  await q(`update job set retry_at = now() + interval '1 hour' where id = $1`, [parked]);
  await engine(); // a worker
  await declarations; // ended before the next build (see the concurrent ensureIndex test below)
  const created = p.createTable('main', 'quotes', {
    ...obj({ text: str, year: num }),
    'x-indexes': [{ fields: [['year']] }],
  });
  const built = async () => (await q('select from idx where tbl = $1 and ready', [await uidOf('quotes')])).length === 1;
  const builtFirst = await within(30_000, built);
  await q('update job set retry_at = now() where id = $1', [parked]); // first: the worker must not wait past the test
  assert.ok(builtFirst, 'a build behind a parked job');
  await created;
  await p.waitJob(parked!);
});

void test('while builds wait for an old snapshot: an entry reads building, a commit passes, a new table registered its index with its catalog version; released, ready, built concurrently', async () => {
  const p = await library('held');
  await p.commit('main');
  let release = await holdSnapshot();
  const created = p.createTable('main', 'sayings', {
    ...obj({ text: str, year: num }),
    'x-indexes': [{ fields: [['year']] }],
  });
  try {
    const catalog = `select xmin::text, uid from ver where tbl = '00000000-0000-0000-0000-000000000000' and id = 'sayings'`;
    await until('sayings created', async () => (await q(catalog)).length);
    const [{ xmin, uid }] = await q(catalog);
    const registered = async () => (await q('select xmin::text from idx where tbl = $1', [uid]))[0];
    assert.equal((await registered())?.xmin, xmin, 'the index registered in the transaction of the catalog version');
  } finally {
    await release();
  }
  for (const id of (await created).pending ?? []) await p.waitJob(id); // its build, before the next snapshot
  release = await holdSnapshot();
  try {
    const save = await p.patchSchema(
      'main',
      'books',
      [{ op: 'add', path: '/x-indexes', value: [{ fields: [['year']] }] }],
      { wait: false },
    );
    await p.waitJob(save.job!); // the save, not its build
    const ready = async () => (await stateOf(p, 'books')) === 'ready';
    await until('the build waits for the old snapshot, or is ready', async () => (await buildWaits()) || ready());
    assert.equal(await stateOf(p, 'books'), 'building', 'built while an old snapshot is open: not concurrently');
    await p.commit('main');
  } finally {
    await release();
  }
  await until('ready', async () => (await stateOf(p, 'books')) === 'ready');
});

void test('a served query on a big table uses its own physical index; an entry on a link field is the link index, no second one', async () => {
  const p = await library('served', await engine(DB, { scanLimit: 300 }), 3000);
  await p.patchSchema('main', 'books', [{ op: 'add', path: '/x-indexes', value: [{ fields: [['year']] }] }]);
  await until('ready', async () => (await stateOf(p, 'books')) === 'ready');
  await q('analyze ver');
  const name = nameOf(await uidOf('books'), yearSpec);
  const scans = async () =>
    (await q('select idx_scan::int as n from pg_stat_user_indexes where indexrelname = $1', [name]))[0].n;
  const before = await scans();
  await countersFlushedAfter(() =>
    p.query(draft, 'books', { where: { data: { path: 'year', equals: 1812 } }, take: 5 }),
  );
  assert.ok((await scans()) > before, `the query did not use ${name}`);
  const physical = async () =>
    (await q('select count(*)::int as n from idx where tbl = $1', [await uidOf('books')]))[0].n;
  const indexes = await physical();
  await p.patchSchema('main', 'books', [
    { op: 'replace', path: '/x-indexes', value: [{ fields: [['year']] }, { fields: [['author']] }] },
  ]);
  assert.equal(await physical(), indexes);
});

void test('a search on a table with a ready search index uses that physical index', async () => {
  const p = await library('searched', await engine(DB, { scanLimit: 300 }), 3000);
  await p.patchSchema('main', 'books', [{ op: 'add', path: '/x-indexes', value: [{ kind: 'search' }] }]);
  await until('ready', async () => (await p.indexes(draft, 'books')).some((i) => 'kind' in i && i.state === 'ready'));
  await q('analyze ver');
  const [{ name }] = await q(`select name from idx where tbl = $1 and spec ->> 'kind' = 'search'`, [
    await uidOf('books'),
  ]);
  const scans = async () =>
    (await q('select idx_scan::int as n from pg_stat_user_indexes where indexrelname = $1', [name]))[0].n;
  const before = await scans();
  let hits: unknown[] = [];
  await countersFlushedAfter(async () => {
    hits = (await p.search(draft, '1234', { tables: ['books'] })).items;
  });
  assert.equal(hits.length, 1);
  assert.ok((await scans()) > before, `the search did not use ${name}`);
});

void test('a build ends failed when its name is taken; the leftover of a killed build is dropped and built again', async () => {
  const p = await library('builds');
  let name = nameOf(await uidOf('books'), yearSpec);
  const declare = (entries: object[]) =>
    p.patchSchema('main', 'books', [{ op: 'add', path: '/x-indexes', value: entries }]);
  await q(`create table "${name}" (x int)`);
  await declare([{ fields: [['year']] }]);
  await until('the build ended', () => buildEnded(name));
  assert.equal(await stateOf(p, 'books'), 'failed', 'built where a table holds the name');
  await revertedThenCommitted(p, name);
  await q(`drop table "${name}"`);
  name = nameOf(await uidOf('books'), yearSpec);
  await declare([]);
  const release = await holdSnapshot();
  const declared = declare([{ fields: [['year']] }])
    .then(async (save) => {
      for (const id of save.pending ?? []) await p.waitJob(id); // its build, in `pending`
    })
    .catch(() => 'its build was killed');
  const kill = `select pg_terminate_backend(pid) from pg_stat_activity where query ilike 'create index concurrently%' and datname = current_database()`;
  await until('the build waits', async () => (await q(kill)).length > 0).finally(release);
  await declared;
  const invalid = async () =>
    (await q('select from pg_index where indexrelid = to_regclass($1) and not indisvalid', [`revisium.${name}`]))
      .length;
  await until('the build ended', () => buildEnded(name));
  if ((await stateOf(p, 'books')) !== 'ready') {
    assert.equal(await invalid(), 1, 'the killed build left an invalid index');
    await declare([]);
    await declare([{ fields: [['year']] }]);
    await until('the build ended', () => buildEnded(name));
  }
  assert.equal(await stateOf(p, 'books'), 'ready');
  assert.equal(await invalid(), 0);
});

void test('a builder waits while another holds the lease of the index name, then builds', async () => {
  const p = await library('leased');
  const name = nameOf(await uidOf('books'), yearSpec);
  await q(`insert into lease values ($1, gen_random_uuid(), now() + interval '1 hour')`, [`index:${name}`]);
  const declared = p.patchSchema('main', 'books', [{ op: 'add', path: '/x-indexes', value: [{ fields: [['year']] }] }]);
  const built = async () => (await stateOf(p, 'books')) === 'ready';
  await until('the builder meets the held lease, or builds', async () => (await builderTriedLease()) || built());
  const state = await stateOf(p, 'books');
  await q('delete from lease where name = $1', [`index:${name}`]); // first: the worker must not wait past the test
  assert.equal(state, 'building', 'built under another holder of the name');
  await declared;
  await until('ready', async () => (await stateOf(p, 'books')) === 'ready');
});

// Regression and feature tests (counted apart): concurrent builds, to the end of the file.
// An ensureIndex call while another build runs `create index concurrently` on `ver` ends, and so does the build.
// A writer in flight holds the build before its last snapshot; the call starts meanwhile (its index ready: it only
// registers; another table's: nothing to wait for), then the writer ends at once. Before the fix the call ended with `analyze ver`: a deadlock.
void test('an ensureIndex during another build ends; the build ends ready', async () => {
  const p = await library('declared-meanwhile', undefined, 0, obj({ title: str, year: num }));
  await p.ensureIndex('authors', ['name']);
  const writer = await side().connect();
  await writer.query('begin');
  await writer.query('lock table ver in row exclusive mode');
  const activity = 'select from pg_stat_activity where datname = current_database()';
  const build = `${activity} and query ilike 'create index concurrently%' and wait_event_type = 'Lock'`;
  let again: Promise<unknown> = Promise.resolve();
  try {
    await p.patchSchema('main', 'books', [{ op: 'add', path: '/x-indexes', value: [{ fields: [['title']] }] }], {
      wait: false,
    });
    await until('the build waits for the writer', async () => (await q(build)).length);
    let settled = false;
    again = p
      .ensureIndex('authors', ['name'])
      .then(
        () => 'ended',
        (e: Error) => e.message,
      )
      .finally(() => (settled = true));
    const analyzing = async () => (await q(`${activity} and query = 'analyze ver'`)).length > 0;
    await until('the call ends, or analyzes ver', async () => settled || analyzing());
  } finally {
    await writer.query('commit');
    writer.release();
  }
  assert.equal(await again, 'ended');
  const title = async () =>
    (await p.indexes(draft, 'books')).find((i) => 'fields' in i && i.fields[0][0] === 'title')?.state;
  await until('the build ready', async () => (await title()) === 'ready');
});

// Flakes (counted apart): conditions instead of sleeps and time windows. A build in `create index concurrently` waits
// for an older snapshot (its virtualxid lock).
async function buildWaits() {
  const activity = `select from pg_stat_activity where datname = current_database() and query ilike 'create index concurrently%'`;
  return (await q(`${activity} and wait_event = 'virtualxid'`)).length > 0;
}
// The build job of index `name` ended: no job of it is unfinished (an index job stays new until it ends).
// The entry of a build that failed on a taken name is all a revert of its table leaves to clean: the revert ends, the
// other relation keeps the name, and the Draft (both tables again) commits.
async function revertedThenCommitted(p: Project, taken: string) {
  const { job } = await p.revert('main', { wait: false });
  await until('the revert ends', async () => (await p.job(job!))?.state === 'done', 20_000);
  assert.equal((await q('select from idx where name = $1', [taken])).length, 0, 'the entry of the taken name is left');
  assert.equal((await q('select to_regclass($1) as r', [taken]))[0].r, taken, 'the table holding the name is gone');
  await p.createTable('main', 'authors', obj({ name: str }));
  const { pending } = await p.createTable('main', 'books', books);
  for (const id of pending ?? []) await p.waitJob(id);
  await p.commit('main');
}
const buildEnded = async (name: string) =>
  !(await q(`select from idx i join job j on j.id = i.job where i.name = $1 and j.state in ('new', 'run')`, [name]))
    .length;
// A builder asked for an index lease (store/leases.ts `taking`; a job's claim wraps it in `with`): its last statement.
const builderTriedLease = async () =>
  (await q(`select from pg_stat_activity where datname = current_database() and query ~ '^\\s*insert into \\S*lease'`))
    .length > 0;
// The engine's clients `call` used flush their statistics when it ends: an index counter is visible at once, not when the
// backend has idled for 10 s (PGSTAT_IDLE_INTERVAL; the window used to be 10 s). Same patch as statements.test.ts.
const usedClients = { on: false, clients: new Set<pg.Client>() };
const sendQuery = pg.Client.prototype.query as (...a: any[]) => any;
pg.Client.prototype.query = function (this: pg.Client, ...a: any[]) {
  if (usedClients.on) usedClients.clients.add(this);
  return sendQuery.apply(this, a);
} as any;
async function countersFlushedAfter(call: () => Promise<unknown>) {
  Object.assign(usedClients, { on: true, clients: new Set() });
  await call().finally(() => (usedClients.on = false));
  for (const c of usedClients.clients) await sendQuery.call(c, 'select pg_stat_force_next_flush()');
}

// A build that failed: on a big table, the query its entry would serve is refused, and the message names the state.
void test('a query a failed build would serve on a big table is scan_refused naming the entry failed', async () => {
  const p = await library('failed-refused', await engine(DB, { scanLimit: 500 }), 1000);
  await q(`create table "${nameOf(await uidOf('books'), yearSpec)}" (x int)`); // the build's name is taken
  await p.patchSchema('main', 'books', [{ op: 'add', path: '/x-indexes', value: [{ fields: [['year']] }] }]);
  await until('the build failed', async () => (await stateOf(p, 'books')) === 'failed');
  await assert.rejects(p.query(draft, 'books', { where: { data: { path: 'year', equals: 1850 } } }), {
    code: 'scan_refused',
    message: /needs index \{"fields":\[\["year"\]\]\}: failed/,
  });
});

// Two entries serve a range on `year`: the narrow one is ready; the wider one, declared before it later, is building
// (a held snapshot keeps its build waiting). The narrow one serves the range, for a count and for a list sorted by `year`.
void test('a ready entry serves a query when a wider entry declared before it is building', async () => {
  const p = await library('ready-after-building', await engine(DB, { scanLimit: 500 }), 1000);
  const declare = (value: object[]) => p.patchSchema('main', 'books', [{ op: 'add', path: '/x-indexes', value }]);
  await declare([{ fields: [['year']] }]);
  await until('the narrow entry ready', async () => (await stateOf(p, 'books')) === 'ready');
  const release = await holdSnapshot();
  try {
    await declare([{ fields: [['year'], ['title']] }, { fields: [['year']] }]);
    const [wide] = await p.indexes(draft, 'books');
    assert.equal(wide.state, 'building', 'the wide entry, first, is building');
    const where = { data: { path: 'year', gte: 1990 } };
    assert.equal(await p.count(draft, 'books', { where }), 50, 'counted through the ready entry');
    const listed = await p.query(draft, 'books', { where, orderBy: { data: { path: 'year' } }, take: 3 });
    assert.equal(listed.items.length, 3, 'listed through the ready entry');
  } finally {
    await release();
  }
});

// A revert drops the indexes of the tables created in its Draft after its last page; a lock on `ver` keeps the drop
// waiting, and it is killed there. The killed drop keeps the lease of the index name until it lapses (a minute); the
// test lapses it at once. The retry drops the indexes before the job ends.
void test('a revert whose index drop fails drops them on the retry: no index of a table created in its Draft is left', async () => {
  const p = await library('revert-drop-killed');
  const names = (await q('select name from idx where tbl = $1', [await uidOf('books')])).map((r) => r.name as string);
  const built = async () =>
    (await q('select from unnest($1::text[]) n where to_regclass(n) is not null', [names])).length;
  const registered = async () => (await q('select from idx where name = any($1)', [names])).length;
  assert.ok(names.length > 0 && (await built()) === names.length, 'the link index of books was built');
  const reader = await side().connect();
  await reader.query('begin');
  await reader.query('lock table ver in access share mode');
  const { job } = await p.revert('main', { wait: false });
  const kill = `select pg_terminate_backend(pid) from pg_stat_activity where query ilike 'drop index concurrently%' and datname = current_database()`;
  await until('the drop waits for the lock', async () => (await q(kill)).length > 0).finally(async () => {
    await reader.query('commit');
    reader.release();
  });
  await q(`update lease set until = now() where name = any($1)`, [names.map((n) => `index:${n}`)]);
  await p.waitJob(job!);
  assert.equal(await built(), 0, 'an index of the reverted table is left');
  assert.equal(await registered(), 0, 'a registry entry of the reverted table is left');
});

// The index names of a table, and how many of them are built and registered.
async function indexesOf(table: string) {
  const names = (await q('select name from idx where tbl = $1', [await uidOf(table)])).map((r) => r.name as string);
  const built = async () =>
    (await q('select from unnest($1::text[]) n where to_regclass(n) is not null', [names])).length;
  const registered = async () => (await q('select from idx where name = any($1)', [names])).length;
  return { names, built, registered };
}
// A lock on `ver` keeps an index drop waiting until the returned release.
async function dropsHeld() {
  const reader = await side().connect();
  await reader.query('begin');
  await reader.query('lock table ver in access share mode');
  return async () => (await reader.query('commit'), reader.release());
}
const dropWaits = async () =>
  (
    await q(
      `select from pg_stat_activity where query ilike 'drop index concurrently%' and datname = current_database() and state = 'active'`,
    )
  ).length > 0;
// The end of a call, read without waiting for it.
function outcomeOf(call: Promise<unknown>) {
  const o: { ended: boolean; error?: Error } = { ended: false };
  call.then(
    () => (o.ended = true),
    (e: Error) => Object.assign(o, { ended: true, error: e }),
  );
  return o;
}

// A partial revert drops the indexes of the table it removes in the call, under a lease of its own; a lock on `ver` keeps
// the drop waiting past the lease time. The test lapses the lease at once (a short `lease` renews it every quarter): the
// call renews it, so another builder cannot take the name while the drop runs.
void test('a partial revert renews the lease of an index name while its drop waits: another builder cannot take the name', async () => {
  const p = await library('revert-part-leased', await engine(DB, { lease: 1000 }));
  const { names, built, registered } = await indexesOf('books');
  assert.ok(names.length > 0 && (await built()) === names.length, 'the link index of books was built');
  const release = await dropsHeld();
  const reverted = p.revert('main', { select: [{ table: 'books' }] });
  let taken: unknown[];
  try {
    await until('the drop waits for the lock', dropWaits);
    const leases = names.map((n) => `index:${n}`);
    const lapsed = await q(`update lease set until = now() where name = any($1) returning name`, [leases]);
    assert.equal(lapsed.length, 1, 'the drop holds the lease of its index name');
    const held = `select from lease where name = $1 and until > clock_timestamp()`;
    await until('the lease is renewed', async () => (await q(held, [lapsed[0].name])).length > 0, 2_000);
    taken = await q(
      `insert into lease values ($1, gen_random_uuid(), now() + interval '1 minute')
       on conflict (name) do update set holder = excluded.holder, until = excluded.until
       where lease.until < clock_timestamp() returning name`,
      [lapsed[0].name],
    );
  } finally {
    await release();
  }
  await reverted;
  assert.equal(taken.length, 0, 'another builder took the index name while the drop ran');
  assert.equal(await built(), 0, 'an index of the reverted table is left');
  assert.equal(await registered(), 0, 'a registry entry is left');
});

// Another holder takes the lease of the index name while the drop waits: the call cancels the drop and fails, and the
// registry entry stays.
void test('a partial revert whose index lease another holder takes cancels its drop and fails, the entry kept', async () => {
  const p = await library('revert-part-lost', await engine(DB, { lease: 1000 }));
  const { names, registered } = await indexesOf('books');
  const release = await dropsHeld();
  const outcome = outcomeOf(p.revert('main', { select: [{ table: 'books' }] }));
  try {
    await until('the drop waits for the lock', dropWaits);
    await q('update lease set holder = gen_random_uuid() where name = any($1)', [names.map((n) => `index:${n}`)]);
    await until('the revert ends while the lock is held', async () => outcome.ended, 5_000);
    assert.equal(await dropWaits(), false, 'the drop was not cancelled');
  } finally {
    await release();
  }
  assert.match(String(outcome.error?.message), /^the lease index:ix_\w+ was lost$/);
  assert.equal(await registered(), names.length, 'the entry of the lost name was removed');
});

// Nine calls of another project wait for its branch, the tenth connection of the engine's pool drops: the renewal finds
// no connection within a quarter of the lease, and the call fails before any drop.
void test('a partial revert with no connection left for its lease renewal fails before it drops an index', async () => {
  const root = await engine(DB, { lease: 1000 });
  const p = await library('revert-part-pool', root);
  await root.createProject('revert-part-pool-busy', { tables: { notes: obj({ text: str }) } });
  const busy = await root.project('revert-part-pool-busy');
  const { names, built, registered } = await indexesOf('books');
  const locker = await side().connect();
  await locker.query('begin');
  await locker.query(
    `select from branch where name = 'main' and project = (select id from project where name = $1) for update`,
    ['revert-part-pool-busy'],
  );
  const puts = Array.from({ length: 9 }, (_, i) => busy.put('main', 'notes', `note-${i}`, { text: 'x' }));
  try {
    const waiting = `select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    await until('nine calls wait for the branch', async () => (await q(waiting)).length >= 9);
    await assert.rejects(p.revert('main', { select: [{ table: 'books' }] }), {
      message: /^no connection for the lease renewal of the index drops within 250 ms$/,
    });
  } finally {
    await locker.query('commit');
    locker.release();
  }
  await Promise.all(puts);
  assert.equal(await built(), names.length, 'an index was dropped');
  assert.equal(await registered(), names.length, 'an entry was removed');
});

// The renewal's connection (the one that renewed after the drop began) is terminated while the drop waits: the call
// fails with the renewal's error once the drop has settled.
void test('a partial revert whose lease renewal fails ends failed with that error after its drop', async () => {
  const p = await library('revert-part-renewal', await engine(DB, { lease: 1000 }));
  const release = await dropsHeld();
  const outcome = outcomeOf(p.revert('main', { select: [{ table: 'books' }] }));
  try {
    await until('the drop waits for the lock', dropWaits);
    const renewer = `select pg_terminate_backend(pid) from pg_stat_activity
      where datname = current_database() and state = 'idle' and query ~ '^\\s*update \\S*lease\\S* set until'
        and query_start > (select query_start from pg_stat_activity where query ilike 'drop index concurrently%')`;
    await until('the renewal connection is terminated', async () => (await q(renewer)).length > 0, 2_000);
    await sleep(500); // two renewals: the next one fails
  } finally {
    await release();
  }
  await until('the revert ends', async () => outcome.ended, 5_000);
  assert.ok(outcome.error, 'the revert ended without the renewal error');
  assert.doesNotMatch(outcome.error.message, /lease .* was lost/);
});

// A purge drops the indexes only its branches used as a revert does: an entry whose index was never built (a table
// holds its name) loses only the entry, and the purge ends.
void test('a purge of a branch whose index was never built, its name taken, removes the entry and ends', async () => {
  const p = await library('purged-taken');
  await p.commit('main');
  await p.fork('side', { branch: 'main', at: 'head' });
  await p.createTable('side', 'notes', obj({ text: str, year: num }));
  const name = nameOf(await uidOf('notes'), yearSpec);
  await q(`create table "${name}" (x int)`);
  await p.patchSchema('side', 'notes', [{ op: 'add', path: '/x-indexes', value: [{ fields: [['year']] }] }]);
  await until('the build ended', () => buildEnded(name));
  await p.deleteBranch('side');
  const { job } = await p.purgeBranch('side', { wait: false });
  await until('the purge ends', async () => !(await q('select from job where id = $1', [job])).length, 20_000);
  assert.equal((await q('select from idx where name = $1', [name])).length, 0, 'the entry of the taken name is left');
  assert.equal((await q('select to_regclass($1) as r', [name]))[0].r, name, 'the table holding the name is gone');
  await q(`drop table "${name}"`);
});

// The type `indexes` returns, checked by tsc: the search entry has no fields, so a reader narrows before reading them.
export const fieldsOf = (i: IndexInfo) =>
  // @ts-expect-error a search entry has no fields
  i.fields;
export const narrowed = (i: IndexInfo): string[][] => ('fields' in i ? i.fields : []);
