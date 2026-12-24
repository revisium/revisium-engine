// Races: a side connection holds the lock a step of the engine takes (the branch row, the project lock) while the engine
// call runs, then changes what that step decides on and lets go. The call must see the change: it waited for the lock.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Admin, Project } from '@revisium/engine';
import { closeAll, DB, engine, q, side, until } from '../harness/db.ts';
import { link, num, obj, str } from '../dsl/schema.ts';
import { corrupted } from '../dsl/adapter.ts';

const PROJECT_LOCK = 22; // store/locks.ts
const books = obj({ title: str });
const outcome = (call: Promise<unknown>) =>
  call.then(
    () => 'done',
    (e) => e.code,
  );
const branchId = async (project: string, branch: string) =>
  (
    await q('select b.id from branch b join project p on p.id = b.project where p.name = $1 and b.name = $2', [
      project,
      branch,
    ])
  )[0].id;
const projectId = async (name: string) => (await q('select id from project where name = $1', [name]))[0].id;
// A side transaction that ran `statements`; `end` runs the last ones and commits.
async function holding(...statements: [string, unknown[]][]) {
  const c = await side().connect();
  await c.query('begin');
  for (const [text, values] of statements) await c.query(text, values);
  return async (...last: [string, unknown[]][]) => {
    for (const [text, values] of last) await c.query(text, values);
    await c.query('commit');
    c.release();
  };
}
async function library(name: string, root?: Admin): Promise<Project> {
  root ??= await engine();
  await root.createProject(name, { tables: { books } });
  const p = await root.project(name);
  await p.put('main', 'books', 'war-and-peace', { title: 'War and Peace' });
  await p.commit('main');
  return p;
}
after(closeAll);

void test('request ids: a retry while the first attempt holds waits and gets its result, one write; a retried cancel gets the stored success', async () => {
  const p = await library('requests', await engine(DB, { worker: false })); // no worker: the job stays where the test puts it
  const version = (await p.draft('main')).version;
  const writing = await holding(['select from branch where id = $1 for update', [await branchId('requests', 'main')]]);
  const first = p.with({ request: 'rename-1' }).rename('main', 'books', 'war-and-peace', 'voina-i-mir');
  await someoneWaits(ROW, first);
  const retry = p.with({ request: 'rename-1' }).rename('main', 'books', 'war-and-peace', 'voina-i-mir');
  await writing();
  assert.deepEqual(await Promise.all([outcome(first), outcome(retry)]), ['done', 'done']);
  assert.equal(
    (await p.draft('main')).version,
    version.replace(/\.(\d+)$/, (_, n) => `.${Number(n) + 1}`),
    'one write',
  );
  const { job } = await p.migrate('main', [{ table: 'books', op: 'add', path: ['pages'], schema: num, default: 0 }], {
    wait: false,
  });
  await q(`update job set state = 'run' where id = $1`, [job]); // as if a worker had started it
  await p.with({ request: 'cancel-1' }).cancelJob(job!);
  await p.with({ request: 'cancel-1' }).cancelJob(job!);
  assert.equal((await p.cancelJob(job!)).phase, 'clean', 'without the request id: a new cancel finds it cleaning');
});

void test('a deciding squash step: a merge from the revision it removes waits and finds it gone; a pin or a merge point made while the step waited for its locks is kept', async () => {
  const p = await library('squashed');
  const [main, project] = [await branchId('squashed', 'main'), await projectId('squashed')];
  await p.fork('staging', { branch: 'main', at: 'head' });
  const twoRevisions = async () => {
    await p.put('main', 'books', 'war-and-peace', { title: `War and Peace, edition ${Math.random()}` });
    const { rev: older } = await p.commit('main');
    await p.put('main', 'books', 'war-and-peace', { title: 'War and Peace, latest' });
    await p.commit('main');
    return older;
  };
  const doomed = await twoRevisions();
  const decided = await holding(
    ['select pg_advisory_xact_lock($1, $2)', [PROJECT_LOCK, project]],
    ['select from branch where id = $1 for update', [main]],
  );
  const merging = outcome(p.merge('staging', { rev: doomed }));
  await someoneWaits(`'advisory', ${ROW}`, merging);
  await decided(['delete from rev where seq = $1', [doomed]]);
  assert.equal(await merging, 'not_found', 'the merge from a revision the step removed');
  const pinned = await twoRevisions();
  const pinning = await holding(['select pg_advisory_xact_lock($1, $2)', [PROJECT_LOCK, project]]);
  const firstRun = p.squash('main', { policy: { keepLast: 1 } });
  const firstWaited = await someoneWaits(`'advisory'`, firstRun);
  await pinning(['update rev set pin = $2 where seq = $1', [pinned, 'release']]);
  await firstRun;
  assert.ok(firstWaited, 'the run waits for the project lock');
  const kept = async () => (await p.revisions('main')).items.map((r) => r.rev);
  assert.ok((await kept()).includes(pinned), 'a pin made while the run waited for the project lock');
  const taken = await twoRevisions(); // the run decides on it, then a merge records it while the run waits for the row
  const deciding = await holding(['select pg_advisory_xact_lock($1, $2)', [PROJECT_LOCK, project]]);
  const secondRun = p.squash('main', { policy: { keepLast: 1 } });
  const secondWaited = await someoneWaits(`'advisory'`, secondRun);
  const recording = await holding(['select from branch where id = $1 for share', [main]]);
  await deciding();
  await someoneWaits(ROW, secondRun);
  await recording(['insert into merged values ($1, $2, $3)', [await branchId('squashed', 'staging'), main, taken]]);
  await secondRun;
  assert.ok(secondWaited, 'the run waits for the project lock');
  assert.ok((await kept()).includes(taken), 'a merge point recorded while the run waited for the branch row');
});

void test('a writer waiting on the branch row while a delete of the branch commits finds the branch gone', async () => {
  const p = await library('deleted');
  const feature = (await p.fork('feature', { branch: 'main', at: 'head' }), await branchId('deleted', 'feature'));
  const deleting = await holding(['select from branch where id = $1 for update', [feature]]);
  const writing = outcome(p.put('feature', 'books', 'anna-karenina', { title: 'Anna Karenina' }));
  await someoneWaits(ROW, writing);
  await deleting(['update branch set deleted = now() where id = $1', [feature]]);
  assert.equal(await writing, 'not_found');
});

void test('two projects merge a schema change into their main at once: each claims its own main only', async () => {
  const [north, south] = [await library('north'), await library('south')];
  for (const p of [north, south]) {
    await p.fork('feature', { branch: 'main', at: 'head' });
    await p.migrate('feature', [{ table: 'books', op: 'add', path: ['pages'], schema: num, default: 0 }]);
    await p.commit('feature');
  }
  const merged = await Promise.all(
    [north, south].map((p) => outcome(p.merge('main', { branch: 'feature', at: 'head' }))),
  );
  assert.deepEqual(merged, ['done', 'done']);
  const second = north.migrate('main', [{ table: 'books', op: 'add', path: ['year'], schema: num, default: 0 }]);
  assert.equal(await outcome(second), 'migration_pending', "north's main holds its migration");
});

void test('rows written while a migration runs, behind its scan, are replayed into its result (ids swapped too)', async () => {
  const p = await library('replayed');
  const many = Array.from({ length: 10_000 }, (_, i) => ({ id: `book-${i}`, data: { title: `Book ${i}` } }));
  for (let i = 0; i < many.length; i += 2000) await p.putMany('main', 'books', many.slice(i, i + 2000));
  await p.commit('main');
  const id = (
    await p.migrate('main', [{ table: 'books', op: 'add', path: ['pages'], schema: num, default: 0 }], {
      wait: false,
    })
  ).job!;
  const scan = async () => (await q('select state, cursor from job where id = $1', [id]))[0];
  await until('the first page is scanned', async () => (await scan()).cursor > 'book-2'); // ids in text order
  const stepping = await holding(['select from job where id = $1 for no key update', [id]]); // the job cannot step
  const during = await scan();
  await p.put('main', 'books', 'book-0', { title: 'First book' }); // the old shape: the job is not done
  await p.remove('main', 'books', 'book-1');
  await p.put('main', 'books', 'anna-karenina', { title: 'Anna Karenina' });
  await p.rename('main', 'books', 'book-2', 'book-two');
  for (const [from, to] of [
    ['book-10', 'swap'],
    ['book-11', 'book-10'],
    ['swap', 'book-11'],
  ])
    await p.rename('main', 'books', from, to);
  await stepping();
  await p.waitJob(id);
  assert.equal(during.state, 'run', 'the writes were made while the job ran');
  const read = (book: string) => p.get({ branch: 'main', at: 'draft' }, 'books', book).then((r) => r?.data ?? null);
  const books = ['book-0', 'book-1', 'anna-karenina', 'book-2', 'book-two', 'book-3', 'book-10', 'book-11'];
  assert.deepEqual(await Promise.all(books.map(read)), [
    { title: 'First book', pages: 0 },
    null,
    { title: 'Anna Karenina', pages: 0 },
    null,
    { title: 'Book 2', pages: 0 },
    { title: 'Book 3', pages: 0 },
    { title: 'Book 11', pages: 0 },
    { title: 'Book 10', pages: 0 },
  ]);
});

// Regression and feature tests (counted apart): migrations, retries, concurrent creates and key cleanup, to the end of
// the file.
void test('loss: a row written while a migration runs, changing only a field the step keeps, is no loss', async () => {
  const root = await engine();
  await root.createProject('lossless', { tables: { books: obj({ title: str, pages: num }) } });
  const p = await root.project('lossless');
  const many = Array.from({ length: 10_000 }, (_, i) => ({ id: `book-${i}`, data: { title: `Book ${i}`, pages: i } }));
  for (let i = 0; i < many.length; i += 2000) await p.putMany('main', 'books', many.slice(i, i + 2000));
  await p.commit('main');
  const { job } = await p.migrate('main', [{ table: 'books', op: 'remove', path: ['pages'] }], { wait: false });
  const scan = async () => (await q('select state, cursor from job where id = $1', [job]))[0];
  await until('the first page is scanned', async () => (await scan()).cursor > 'book-2');
  const stepping = await holding(['select from job where id = $1 for no key update', [job]]);
  await p.put('main', 'books', 'book-0', { title: 'First book', pages: 0 }); // pages as committed
  await stepping();
  assert.equal(await outcome(p.waitJob(job!)), 'done');
  assert.deepEqual((await p.get({ branch: 'main', at: 'draft' }, 'books', 'book-0'))?.data, { title: 'First book' });
});

// A step that failed once (a transient error, here a trigger raising on the first version written) and then passed.
void test('retry: a job retried after a transient error ends done without the error; a dry one gives its preview', async () => {
  const root = await engine();
  await root.createProject('retried', { tables: { books } });
  const p = await root.project('retried');
  await p.put('main', 'books', 'war-and-peace', { title: 'War and Peace' });
  await p.commit('main');
  await q(`create sequence once; create function fail_once() returns trigger language plpgsql as $$ begin
    if nextval('once') = 1 then raise exception 'a transient error'; end if; return new; end $$;
    create trigger fail_once before insert on ver for each row execute function fail_once()`);
  const addPages = (o: { dry?: boolean }) =>
    p.migrate('main', [{ table: 'books', op: 'add', path: ['pages'], schema: num, default: 0 }], o);
  const preview = await addPages({ dry: true });
  assert.equal(preview.done, true);
  await q(`select setval('once', 1, false)`);
  const { job } = await addPages({});
  assert.equal((await p.job(job!)).error, undefined);
  await q('drop trigger fail_once on ver; drop function fail_once; drop sequence once');
});

// Two creates of one new id at once. put and putMany: one gets conflict (when they overlap: up to ten tries), its
// retry replaces. batch locks the Draft exclusively: two run one after the other, both done (the last wins).
void test('creates: of two concurrent creates of one new id, one gets conflict and its retry replaces; batches queue', async () => {
  const p = await library('creates');
  const put = (title: string) => p.put('main', 'books', 'new-book', { title });
  const putMany = (title: string) => p.putMany('main', 'books', [{ id: 'new-book', data: { title } }]);
  const batch = (title: string) => p.batch('main', [{ table: 'books', put: [{ id: 'new-book', data: { title } }] }]);
  const both = async (write: (title: string) => Promise<unknown>) => {
    await p.revert('main');
    return Promise.all([outcome(write('first')), outcome(write('second'))]);
  };
  for (const write of [put, putMany]) {
    let outcomes = await both(write);
    for (let i = 1; i < 10 && !outcomes.includes('conflict'); i++) outcomes = await both(write);
    assert.deepEqual([...outcomes].sort(), ['conflict', 'done'], write.name);
    const retried = outcomes[0] === 'conflict' ? 'first' : 'second';
    await write(retried);
    assert.deepEqual((await p.get({ branch: 'main', at: 'draft' }, 'books', 'new-book'))?.data, { title: retried });
  }
  assert.deepEqual(await both(batch), ['done', 'done']);
});

// A job's cleanup frees a key nobody else holds, as a purge does. Project A holds a photo; B's import (or
// dry apply) stages it; A is purged meanwhile and keeps the key for B; then B's job fails, is cancelled or ends dry: the
// key is freed. The job waits between the stage and its end at a gate: a second key, locked aside, that its next page
// locks. A second engine's worker runs the purge while the first waits there.
const KEY_LOCK = 21; // store/locks.ts
const file = { $ref: 'builtin:File' };
const albums = { photos: obj({ title: str, photo: file }), scans: obj({ title: str, scan: file }) };
const ENDS = { fails: 'invalid_data', cancelled: 'cancelled', dry: 'done' };
async function strandedKey(how: keyof typeof ENDS) {
  const root = await engine();
  await engine(DB, { lease: 30_000 }); // the second worker
  const [key, gateKey] = [`${how}-photo-${process.pid}-${Date.now()}`, `${how}-gate-${process.pid}-${Date.now()}`];
  const info = { size: 5, mimeType: 'image/jpeg', hash: 'sha256:aa' };
  const holder = async (name: string, rows: [table: string, id: string, fileId: string][]) => {
    await root.createProject(`${how}-${name}`, { tables: albums });
    const p = await root.project(`${how}-${name}`);
    for (const [table, id, fileId] of rows) {
      await p.put('main', table, id, { title: id, [table === 'photos' ? 'photo' : 'scan']: { fileId } });
      await p.upload('main', table, id, fileId, info);
    }
    await p.commit('main');
    return p;
  };
  const exporter = await holder('exporter', [
    ['photos', 'sunset', key],
    ['scans', 'gate', gateKey],
    ['scans', 'late', gateKey],
  ]);
  await holder('a', [['photos', 'sunset', key]]);
  const dir = join(tmpdir(), `${key}-package`);
  let pkg = { dir, digest: await exporter.export({ branch: 'main', at: 'head' }, dir) };
  const scan = { fileId: gateKey, status: 'uploaded', url: `/files/${gateKey}`, ...info }; // as exported
  if (how === 'fails') pkg = corrupted(dir, 'late-failure', { table: 'scans', id: 'late', data: { title: 7, scan } });
  await root.deleteProject(`${how}-exporter`);
  await root.purgeProject(`${how}-exporter`); // the gate key is held by nobody now
  const b =
    how === 'dry' ? await holder('b', []) : (await root.createProject(`${how}-b`), await root.project(`${how}-b`));
  const gate = await holding(['select pg_advisory_xact_lock($1, hashtext($2))', [KEY_LOCK, gateKey]]);
  const { job } =
    how === 'dry'
      ? await b.apply('main', pkg.dir, pkg.digest, { dry: true, wait: false })
      : await b.import('main', pkg.dir, pkg.digest, { wait: false });
  await until('the job staged the key', async () => (await q('select from files_held where job = $1', [job])).length);
  assert.ok(await someoneWaits(`'advisory'`, b.waitJob(job!)), 'the job waits at the gate');
  await root.deleteProject(`${how}-a`);
  await root.purgeProject(`${how}-a`);
  assert.ok(!(await root.freed()).includes(key), "the purge keeps the key B's job staged");
  const cancelling = how === 'cancelled' && b.cancelJob(job!); // it waits for the job's step
  await gate();
  await cancelling;
  assert.equal(await outcome(b.waitJob(job!)), ENDS[how]);
  assert.ok((await root.freed()).includes(key), "the job's cleanup frees the key nobody holds");
  await root.forgetFreed([key, gateKey]);
}
for (const how of ['fails', 'cancelled', 'dry'] as const)
  void test(`key cleanup: a key staged by a job that ${how === 'dry' ? 'ends dry' : how} after its holder's purge is freed`, () =>
    strandedKey(how));

// Two create-only writes (`expect: null`) of one new id at once. put and putMany: one gets conflict
// (when they overlap, as in the test above), its retry is `exists` and the row stays the other's; two batches queue:
// the second is `exists`.
void test('create-only: of two concurrent create-only writes one gets conflict and its retry exists; batches queue', async () => {
  const p = await library('create-only');
  const draftTitle = async () => (await p.get({ branch: 'main', at: 'draft' }, 'books', 'new-book'))?.data;
  const put = (title: string) => p.put('main', 'books', 'new-book', { title }, { expect: null });
  const putMany = (title: string) => p.putMany('main', 'books', [{ id: 'new-book', data: { title }, expect: null }]);
  const batch = (title: string) =>
    p.batch('main', [{ table: 'books', put: [{ id: 'new-book', data: { title }, expect: null }] }]);
  const atOnce = async (write: (title: string) => Promise<unknown>) => {
    await p.revert('main');
    return Promise.all([outcome(write('first')), outcome(write('second'))]);
  };
  for (const write of [put, putMany]) {
    let outcomes = await atOnce(write);
    for (let i = 1; i < 10 && !outcomes.includes('conflict'); i++) outcomes = await atOnce(write);
    assert.deepEqual([...outcomes].sort(), ['conflict', 'done'], write.name);
    const [retried, created] = outcomes[0] === 'conflict' ? ['first', 'second'] : ['second', 'first'];
    assert.equal(await outcome(write(retried)), 'exists', write.name);
    assert.deepEqual(await draftTitle(), { title: created });
  }
  assert.deepEqual([...(await atOnce(batch))].sort(), ['done', 'exists']);
});

// Flakes (counted apart): a call waits for a lock (wait events of pg_stat_activity: `advisory`, or a row's) or ends
// first; whether it waited. It replaces fixed sleeps before the holder lets go and a 5 s deadline, both lost under load.
const ROW = `'transactionid', 'tuple'`;
async function someoneWaits(kinds: string, call: Promise<unknown>) {
  let ended = false;
  void call.then(
    () => (ended = true),
    () => (ended = true),
  );
  const waiting = `select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'
    and wait_event in (${kinds})`;
  let waits = false;
  await until('a call waits for a lock, or ends', async () => (waits = (await q(waiting)).length > 0) || ended);
  return waits;
}

// A put linking a row and the removal of that row, at once: they meet on the row's key. Either the put commits first
// and the removal finds its referrer (`in_use`), or the removal commits first and the put is `dangling_ref`; never both.
void test('a put linking a row and the removal of that row at once: one of them is refused, never both done', async () => {
  const root = await engine();
  await root.createProject('link-race', {
    tables: { authors: obj({ name: str }), books: obj({ author: link('authors') }) },
  });
  const p = await root.project('link-race');
  for (let i = 0; i < 20; i++) {
    await p.put('main', 'authors', `author-${i}`, { name: `Author ${i}` });
    const both = await Promise.all([
      outcome(p.put('main', 'books', `book-${i}`, { author: `author-${i}` })),
      outcome(p.remove('main', 'authors', `author-${i}`)),
    ]);
    assert.ok(['done in_use', 'dangling_ref done'].includes(both.join(' ')), both.join(' '));
  }
  const { items } = await p.list({ branch: 'main', at: 'draft' }, 'books');
  for (const book of items)
    assert.ok(await p.get({ branch: 'main', at: 'draft' }, 'authors', (book.data as { author: string }).author));
});
