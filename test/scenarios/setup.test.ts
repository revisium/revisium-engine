// Setup and connections: `init` keeps the engine's tables and refuses another storage format, `reset` empties them; a terminated backend
// fails the call that used it, never the process.
import assert from 'node:assert/strict';
import { afterAll, test } from 'vitest';
import create from '@revisium/engine';
import { closeAll, DB, engine, PLUGINS, q, side, sleep, until } from '../harness/db.ts';
import { obj, str } from '../dsl/schema.ts';
import { ratings } from '../harness/releases.ts';

afterAll(closeAll);
const draft = { branch: 'main', at: 'draft' } as const;

test('init keeps the tables and their rows; tables in another storage format, or unstamped, are refused and stay', async () => {
  const url = `${DB}_setup`;
  const first = await engine(url, { worker: false });
  await first.createTable('main', 'notes', obj({ text: str }));
  await first.put('main', 'notes', 'first-note', { text: 'kept' });
  const second = create(url, [...PLUGINS], { worker: false });
  await second.init();
  assert.deepEqual((await second.get(draft, 'notes', 'first-note'))?.data, { text: 'kept' });
  await q(`update format set version = 9 where owner = 'engine'`, [], url); // the format before a job's retry
  await assert.rejects(second.init(), { code: 'unsupported', message: /format 9; this engine reads format 10/ });
  await q('drop table format', [], url);
  await assert.rejects(second.init(), { code: 'unsupported', message: /format unknown/ });
  assert.deepEqual(await first.tables(draft), ['notes'], 'nothing dropped');
  await first.reset(); // drops the engine's tables and makes them anew
  assert.deepEqual(await first.tables(draft), []);
  await second.close();
});

test('a terminated backend fails the call that used it; the idle ones are replaced; the process lives', async () => {
  const e = await engine(DB, { worker: false });
  await e.createTable('main', 'notes', obj({ text: str }));
  await e.put('main', 'notes', 'before', { text: 'written' });
  await Promise.all([1, 2, 3].map(() => e.get(draft, 'notes', 'before'))); // idle clients in the pool
  const lock = await side().connect();
  await lock.query('begin');
  await lock.query(
    `select from branch where name = 'main' and project = (select id from project where name = 'default') for update`,
  );
  // Its rejection is expected from the start: it may come before the terminate below returns.
  const waiting = assert.rejects(e.put('main', 'notes', 'during', { text: 'lost' }));
  await until('the put waits for the branch row', async () => (await q(ROW_WAIT)).length > 0);
  const others = 'datname = current_database() and pid not in (pg_backend_pid(), $1)';
  await q(`select pg_terminate_backend(pid) from pg_stat_activity where ${others}`, [(lock as any).processID]);
  await waiting;
  await lock.query('commit');
  lock.release();
  await sleep(300); // the error events of the ended clients are handled by then
  await e.put('main', 'notes', 'after', { text: 'written' });
  assert.deepEqual((await e.get(draft, 'notes', 'after'))?.data, { text: 'written' });
});

// Regression and feature tests (counted apart): upgrade under a request id, to the end of the file.
test('upgrade: upgrade under a request id adds the missing built-ins and migrates an older one in one call', async () => {
  const { system } = await import('@revisium/engine');
  const url = `${DB}_upgrade`;
  const now = await engine(url, { release: 2 }); // makes the database
  const older = create(url, [...PLUGINS.filter((x) => x !== system), ratings(1)], { worker: false });
  await older.init();
  await older.createProject('studio');
  await older.close();
  const p = await now.project('studio');
  await p.with({ request: 'upgrade-1' }).upgrade('main');
  const defs: Record<string, any> = Object.fromEntries((await p.definitions(draft)).map((d) => [d.name, d.schema]));
  const saved = (d: string) => d.startsWith('builtin:') && !defs[d]['x-definition'].kind; // kinds are listed, never saved
  const builtins = Object.keys(defs).filter(saved);
  assert.deepEqual(builtins.sort(), [
    'builtin:Badge',
    'builtin:File',
    'builtin:Rating',
    'builtin:createdAt',
    'builtin:id',
    'builtin:updatedAt',
    'builtin:version',
  ]);
  assert.ok('votes' in defs['builtin:Rating'].properties, 'Rating@2');
});

test('upgrade: a retry of a completed upgrade, or an upgrade with nothing left, is done with no job', async () => {
  const url = `${DB}_upgrade_retry`;
  const now = await engine(url, { release: 2 });
  const older = create(url, [...PLUGINS, ratings(1)], { worker: false });
  await older.init();
  await older.createProject('studio');
  await older.close();
  const p = await now.project('studio');
  const first = await p.with({ request: 'upgrade-1' }).upgrade('main');
  assert.ok(first.job && first.done, 'the upgrade is one job');
  assert.deepEqual(await p.with({ request: 'upgrade-1' }).upgrade('main'), { done: true }, 'the retry');
  assert.deepEqual(await p.with({ request: 'upgrade-2' }).upgrade('main'), { done: true }, 'nothing left');
});

// Regression: a handle took every function on the plugin's class prototypes, its private helpers included.
test('the files plugin adds the methods it names and nothing else: upload and usage; freed, forgetFreed and usage on the root', async () => {
  const root = await engine(`${DB}_handle_methods`, { worker: false });
  await root.createProject('handles');
  const p = await root.project('handles');
  const members = (handle: object, names: string[]) => names.filter((name) => name in handle);

  assert.deepEqual(members(p, ['upload', 'usage', 'uploadIn', 'base', 'storage']), ['upload', 'usage']);
  assert.deepEqual(members(root, ['freed', 'forgetFreed', 'usage', 'base', 'storage']), [
    'freed',
    'forgetFreed',
    'usage',
  ]);
  assert.deepEqual(await p.usage(), { files: 0, bytes: 0 }, 'bound to its instance');
  assert.deepEqual(await root.freed(), []);
});

// A purged project's old handle: a write under a request id is not_found, as without one.
test("a write under a request id through a purged project's handle is not_found", async () => {
  const root = await engine(`${DB}_purged_request`);
  await root.createProject('gone');
  const p = await root.project('gone');
  await p.createTable('main', 'notes', obj({ text: str }));
  await root.deleteProject('gone');
  await root.purgeProject('gone');
  await assert.rejects(p.put('main', 'notes', 'first', { text: 'x' }), { code: 'not_found' });
  await assert.rejects(p.with({ request: 'late' }).put('main', 'notes', 'first', { text: 'x' }), { code: 'not_found' });
});

// Flakes (counted apart): a call that waits for a row another transaction locked (it waited for a fixed 300 ms before).
const ROW_WAIT = `select from pg_stat_activity where datname = current_database() and wait_event in ('transactionid', 'tuple')`;
