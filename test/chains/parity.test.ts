// Regression and feature tests (counted apart): host tables, create-only writes, a project's root, the whole file.
// Names and writes the production core needs: `host:` tables (the host's own, e.g. its views) are ordinary tables that
// `tables(at)` and a search over every table leave out unless asked; `expect: null` creates only; a project's first
// branch takes any name (`root`) and is the one that cannot be deleted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { SIDE, engine, until } from '../harness/db.ts';
import { chain } from '../dsl/run.ts';
import {
  batch,
  branches,
  commit,
  deleteBranch,
  deleteProject,
  deleted,
  diff,
  draft,
  fork,
  head,
  listedTables,
  migrate,
  on,
  project,
  projects,
  purgeProject,
  put,
  putMany,
  refused,
  remove,
  renameTable,
  rows,
  search,
  see,
  table,
  tables,
} from '../dsl/actions.ts';
import { fieldRef, num, obj, str, tableRef as tableName } from '../dsl/schema.ts';

const tableRef = tableName();
const views = obj({ title: str, source: tableRef, sortBy: fieldRef('source') });

// A view over the books, and a view over the views themselves: both reference tables and fields by identity.
chain('a host: table is left out of tables() and search unless asked; diff lists it, a partial commit takes it', [
  table('books', obj({ title: str, pages: num })),
  put('books', 'dune', { title: 'Dune', pages: 412 }),
  commit(),
  table('host:views', views),
  put('host:views', 'long-books', { title: 'Dune and other long books', source: 'books', sortBy: 'pages' }),
  put('host:views', 'all-views', { title: 'Views by title', source: 'host:views', sortBy: 'title' }),
  put('books', 'emma', { title: 'Emma', pages: 474 }),
  listedTables(draft(), ['books']),
  tables(draft(), ['books', 'host:views']),
  search(draft(), 'dune', undefined, ['books/dune']),
  search(draft(), 'dune', { host: true }, ['books/dune', 'host:views/long-books']),
  search(draft(), 'dune', { tables: ['host:views'] }, ['host:views/long-books']),
  diff(head(), draft(), [
    'added books/emma',
    'added host:views',
    'added host:views/all-views',
    'added host:views/long-books',
  ]),
  commit({ select: [{ table: 'host:views' }] }),
  listedTables(head(), ['books']),
  tables(head(), ['books', 'host:views']),
  diff(head(), draft(), ['added books/emma']),
  renameTable('books', 'novels'),
  renameTable('host:views', 'host:saved-views'),
  migrate([
    { table: 'novels', op: 'move', path: ['pages'], to: ['length'] },
    { table: 'host:saved-views', op: 'move', path: ['title'], to: ['name'] },
  ]),
  listedTables(draft(), ['novels']),
  rows(draft(), 'host:saved-views', {
    'all-views': { name: 'Views by title', source: 'host:saved-views', sortBy: 'name' },
    'long-books': { name: 'Dune and other long books', source: 'novels', sortBy: 'length' },
  }),
  see(head(), 'host:views', 'all-views', { title: 'Views by title', source: 'host:views', sortBy: 'title' }),
]);

chain('expect null creates only: put, putMany and batch refuse a row that exists (exists), nothing written', [
  table('authors', obj({ name: str })),
  put('authors', 'tolstoy', { name: 'Leo Tolstoy' }, { expect: null }),
  refused(
    'exists',
    [{ table: 'authors', id: 'tolstoy' }],
    put('authors', 'tolstoy', { name: 'Other' }, { expect: null }),
  ),
  commit(),
  refused(
    'exists',
    [{ table: 'authors', id: 'tolstoy' }],
    putMany('authors', [
      { id: 'chekhov', data: { name: 'Anton Chekhov' }, expect: null },
      { id: 'tolstoy', data: { name: 'Other' }, expect: null },
    ]),
  ),
  see(draft(), 'authors', 'chekhov', null),
  putMany('authors', [
    { id: 'chekhov', data: { name: 'Anton Chekhov' }, expect: null },
    { id: 'tolstoy', data: { name: 'Lev Tolstoy' } },
  ]),
  refused(
    'exists',
    [{ table: 'authors', id: 'chekhov' }],
    batch([{ table: 'authors', put: [{ id: 'chekhov', data: { name: 'Other' }, expect: null }] }]),
  ),
  batch([{ table: 'authors', put: [{ id: 'gogol', data: { name: 'Nikolai Gogol' }, expect: null }] }]),
  remove('authors', 'gogol'),
  put('authors', 'gogol', { name: 'N. V. Gogol' }, { expect: null }),
  rows(draft(), 'authors', {
    chekhov: { name: 'Anton Chekhov' },
    gogol: { name: 'N. V. Gogol' },
    tolstoy: { name: 'Lev Tolstoy' },
  }),
]);

// The importer's projects keep production's `master`. The first branch is the one without a fork point, whatever its
// name: a fork named `main` is an ordinary branch. A purge runs as a job of the first branch, also with no `main` at all.
chain('a project with root master: master cannot be deleted, a fork named main can; the project purges', [
  project('imported', { root: 'master' }),
  on('master', table('authors', obj({ name: str })), put('authors', 'tolstoy', { name: 'Leo Tolstoy' }), commit()),
  fork('main', head('master')),
  branches(['main', 'master']),
  on('main', put('authors', 'chekhov', { name: 'Anton Chekhov' })),
  refused('invalid_state', undefined, deleteBranch('master')),
  deleteBranch('main'),
  deleted(['main']),
  deleteProject('imported'),
  purgeProject('imported'),
  project('import-without-main', { root: 'master' }),
  deleteProject('import-without-main'),
  purgeProject('import-without-main'),
  project('after-purge'),
  projects(['after-purge', 'p']),
  branches(['main']),
]);

// A read takes its options when it starts: a change of the object while the read waits on the database is not seen.
async function changedWhileBlocked<T>(read: () => Promise<T>, change: () => void): Promise<T> {
  const c = new pg.Client(SIDE);
  await c.connect();
  await c.query('begin');
  await c.query('lock table revisium.ver in access exclusive mode');
  const out = read();
  const waiting = `select from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`;
  await until('the read waits on the lock', async () => (await c.query(waiting)).rowCount);
  change();
  await c.query('commit');
  await c.end();
  return out;
}

void test('host tables: tables() and schema() read their options when they start', async () => {
  const e = await engine();
  const project = `options-read-${process.pid}`;
  await e.createProject(project);
  const p = await e.project(project);
  await p.createTable('main', 'books', obj({ title: str }));
  await p.createTable('main', 'host:views', obj({ title: str }));
  const at = { branch: 'main', at: 'draft' } as const;
  const listing: { host?: boolean } = {};
  const listed = await changedWhileBlocked(
    () => p.tables(at, listing),
    () => (listing.host = true),
  );
  assert.deepEqual(listed, ['books']);
  const shape: { bundle?: boolean } = {};
  const read = await changedWhileBlocked(
    () => p.schema(at, 'books', shape),
    () => (shape.bundle = true),
  );
  assert.equal(JSON.stringify(read), JSON.stringify(await p.schema(at, 'books')));
});
