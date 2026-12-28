// Packages: a package whose last row breaks its schema imports nothing and leaves an empty, writable project; the good
// package then imports, and the copy reads as the exported revision (the model holds the snapshot). Export refusals;
// an import of the row with the empty id, links and indexes; apply of a release onto a project with content (by
// lineage, mirror, by names). Apply is not modelled: literals decide.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chain, session } from '../dsl/run.ts';
import {
  apply,
  cancel,
  commit,
  corrupt,
  diff,
  draft,
  draftInfo,
  exportTo,
  head,
  history,
  importFrom,
  indexes,
  job,
  migrate,
  nowait,
  open,
  project,
  put,
  putMany,
  refused,
  remove,
  rename,
  renameTable,
  rev,
  revert,
  rows,
  settle,
  table,
  tables,
} from '../dsl/actions.ts';
import { fieldRef, link, num, obj, str, tableRef } from '../dsl/schema.ts';

// Paused (no worker): the import's job stays queued, so a second import and a table step meet it.
chain(
  'import: one at a time; a table step waits for it; cancelled, the project takes the import again',
  [
    table('recipes', obj({ name: str })),
    put('recipes', 'borscht', { name: 'Borscht' }),
    commit({ label: 'cookbook' }),
    exportTo(rev('cookbook'), 'cookbook-package'),
    project('kitchen'),
    nowait(importFrom('cookbook-package', { label: 'first-import' })),
    refused('job_pending', undefined, nowait(importFrom('cookbook-package'))),
    refused('job_pending', undefined, table('menus', obj({ name: str }))),
    cancel('first-import'),
    job('first-import', 'cancelled'),
    nowait(importFrom('cookbook-package')),
  ],
  { paused: true },
);

chain('import: a late invalid row leaves nothing; the good package then imports whole', [
  table('customers', obj({ name: str })),
  table('orders', obj({ customer: str, amount: num })),
  putMany('customers', [
    { id: 'ann', data: { name: 'Ann' } },
    { id: 'bob', data: { name: 'Bob' } },
  ]),
  putMany('orders', [
    { id: 'anns-first', data: { customer: 'ann', amount: 3 } },
    { id: 'anns-second', data: { customer: 'ann', amount: 4 } },
    { id: 'bobs-order', data: { customer: 'bob', amount: 5 } },
  ]),
  commit({ label: 'orders-placed' }),
  exportTo(rev('orders-placed'), 'orders-package'),
  corrupt('orders-package', 'corrupt-package', {
    table: 'orders',
    id: 'bobs-order',
    data: { customer: 'bob', amount: 'not-a-number' },
  }),
  project('restored'),
  refused('invalid_data', undefined, importFrom('corrupt-package')),
  table('probe', obj({ value: num })),
  revert(),
  importFrom('orders-package'),
]);

// Regression: a refused import changes nothing, so the Draft's version stays (a client holding it goes on).
void test('import refused: the Draft version stays', async () => {
  const s = await session();
  await s.do(
    table('books', obj({ pages: num })),
    putMany('books', [{ id: 'dune', data: { pages: 412 } }]),
    commit({ label: 'published' }),
  );
  await s.do(
    exportTo(rev('published'), 'books-package'),
    corrupt('books-package', 'corrupt-package', { table: 'books', id: 'dune', data: { pages: 'many' } }),
    project('restored'),
  );
  const before = await s.fingerprint('main');
  await s.do(refused('invalid_data', undefined, importFrom('corrupt-package')));
  assert.deepEqual(await s.fingerprint('main'), before);
});

chain('export: a Draft is refused; so is a property name with a dot while a field reference exists', [
  table('reports', obj({ 'total.net': num })),
  table('columns', obj({ source: tableRef(), field: fieldRef('source') })),
  put('reports', 'march', { 'total.net': 10 }),
  commit({ label: 'first-report' }),
  refused('unsupported', undefined, exportTo(draft(), 'draft-package')),
  refused('unsupported', undefined, exportTo(rev('first-report'), 'dotted-package')),
]);

// The row with the empty id is the first of every pass; links arrive by identity (a rename after the import follows).
chain('import: the row with the empty id, links by identity, declared indexes', [
  table('authors', { ...obj({ name: str }), 'x-indexes': [{ fields: [['name']] }] }),
  table('books', obj({ title: str, author: link('authors') })),
  putMany('authors', [
    { id: '', data: { name: 'Anonymous' } },
    { id: 'tolstoy', data: { name: 'Tolstoy' } },
  ]),
  putMany('books', [
    { id: '', data: { title: 'Beowulf', author: '' } },
    { id: 'war-and-peace', data: { title: 'War and Peace', author: 'tolstoy' } },
  ]),
  commit({ label: 'catalogue' }),
  exportTo(rev('catalogue'), 'catalogue-package'),
  project('mirror-site'),
  importFrom('catalogue-package'),
  settle(), // the declared index builds after the import (its `pending`)
  indexes(draft(), 'authors', [{ fields: [['name']], state: 'ready' }]),
  rename('authors', '', 'anonymous'),
  rename('authors', 'tolstoy', 'leo-tolstoy'),
  rows(draft(), 'books', {
    '': { title: 'Beowulf', author: 'anonymous' },
    'war-and-peace': { title: 'War and Peace', author: 'leo-tolstoy' },
  }),
]);

const books = obj({ title: str, pages: num });
const firstEdition = [
  { id: 'war-and-peace', data: { title: 'War and Peace', pages: 1225 } },
  { id: 'anna-karenina', data: { title: 'Anna Karenina', pages: 864 } },
  { id: 'the-cossacks', data: { title: 'The Cossacks', pages: 200 } },
];
// The bookshop imported the publisher's first edition and added a book of its own; the second edition renames a row, a
// field and a table, changes a row and removes one.
chain('apply: a release of the same lineage brings renames and changes; rows only the target has stay, reshaped', [
  project('publisher'),
  table('books', books),
  table('genres', obj({ name: str })),
  putMany('books', firstEdition),
  put('genres', 'novel', { name: 'Novel' }),
  commit({ label: 'first-edition' }),
  exportTo(rev('first-edition'), 'first-edition-package'),
  project('bookshop'),
  importFrom('first-edition-package'),
  put('books', 'resurrection', { title: 'Resurrection', pages: 483 }),
  table('wishlist', obj({ title: str })),
  commit({ label: 'bookshop-opened' }),
  open('publisher'),
  rename('books', 'anna-karenina', 'karenina'),
  put('books', 'war-and-peace', { title: 'War and Peace', pages: 1300 }),
  remove('books', 'the-cossacks'),
  migrate([{ op: 'move', table: 'books', path: ['pages'], to: ['pageCount'] }]),
  renameTable('genres', 'categories'),
  commit({ label: 'second-edition' }),
  exportTo(rev('second-edition'), 'second-edition-package'),
  open('bookshop'),
  put('books', 'resurrection', { title: 'Resurrection (draft)', pages: 483 }),
  refused('invalid_state', undefined, apply('second-edition-package')),
  revert(),
  apply('second-edition-package', { dry: true }),
  draftInfo('main', { changes: false }),
  apply('second-edition-package'),
  tables(draft(), ['books', 'categories', 'wishlist']),
  history(draft(), 'categories', undefined, ['draft changed from genres', 'bookshop-opened added']),
  rows(draft(), 'books', {
    karenina: { title: 'Anna Karenina', pageCount: 864 },
    resurrection: { title: 'Resurrection', pageCount: 483 },
    'the-cossacks': { title: 'The Cossacks', pageCount: 200 },
    'war-and-peace': { title: 'War and Peace', pageCount: 1300 },
  }),
  diff(head(), draft(), [
    'changed books',
    'changed books/karenina renamed from anna-karenina',
    'changed books/resurrection',
    'changed books/the-cossacks',
    'changed books/war-and-peace',
    'changed categories renamed from genres unmodified',
  ]),
  commit(),
  apply('second-edition-package', { mirror: true }),
  tables(draft(), ['books', 'categories']),
  rows(draft(), 'books', {
    karenina: { title: 'Anna Karenina', pageCount: 864 },
    'war-and-peace': { title: 'War and Peace', pageCount: 1300 },
  }),
  commit(),
  apply('second-edition-package'),
  draftInfo('main', { changes: false }),
]);

// Two shops made the same table on their own (other uids and node ids): matched by name and place, rows by id.
chain('apply by names: a table both projects made on their own; rows adopted by id, the others created or kept', [
  project('north-shop'),
  table('books', books),
  putMany('books', firstEdition),
  commit({ label: 'north-catalogue' }),
  exportTo(rev('north-catalogue'), 'north-package'),
  project('south-shop'),
  table('books', books),
  putMany('books', [
    { id: 'war-and-peace', data: { title: 'War & Peace', pages: 1225 } },
    { id: 'resurrection', data: { title: 'Resurrection', pages: 483 } },
  ]),
  commit(),
  apply('north-package'),
  rows(draft(), 'books', {
    'anna-karenina': { title: 'Anna Karenina', pages: 864 },
    resurrection: { title: 'Resurrection', pages: 483 },
    'the-cossacks': { title: 'The Cossacks', pages: 200 },
    'war-and-peace': { title: 'War and Peace', pages: 1225 },
  }),
  diff(head(), draft(), ['added books/anna-karenina', 'added books/the-cossacks', 'changed books/war-and-peace']),
  commit(),
  apply('north-package'),
  draftInfo('main', { changes: false }),
]);

// Regression and feature tests (counted apart): coverage gaps, to the end of the file.
// Apply: a table and a definition only the release has are created. Refusals: a table the target deleted is not restored; a package id a
// target row it does not match holds; a package row whose uid a row of another table holds; a row line without a uid.
// Nothing is applied.
import { createHash } from 'node:crypto';
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { def, deleteTable } from '../dsl/actions.ts';
import { use } from '../dsl/schema.ts';
chain(
  'apply: a new table and definition of the release are created; refused: an id a row it does not match holds, a table the target deleted',
  [
    project('publisher'),
    table('books', obj({ title: str })),
    table('genres', obj({ name: str })),
    put('books', 'war-and-peace', { title: 'War and Peace' }),
    commit({ label: 'first-edition' }),
    exportTo(rev('first-edition'), 'first-edition-package'),
    rename('books', 'war-and-peace', 'war'),
    def('Address', obj({ city: str })),
    table('authors', obj({ name: str, home: use('Address') })),
    put('authors', 'tolstoy', { name: 'Tolstoy', home: { city: 'Yasnaya Polyana' } }),
    commit({ label: 'second-edition' }),
    exportTo(rev('second-edition'), 'second-edition-package'),
    project('bookshop'),
    importFrom('first-edition-package'),
    put('books', 'war', { title: 'War of the Worlds' }),
    commit(),
    refused('exists', [{ table: 'books', id: 'war' }], apply('second-edition-package')),
    draftInfo('main', { changes: false }),
    rename('books', 'war', 'war-of-the-worlds'),
    commit(),
    apply('second-edition-package'),
    rows(draft(), 'authors', { tolstoy: { name: 'Tolstoy', home: { city: 'Yasnaya Polyana' } } }),
    deleteTable('genres'),
    commit(),
    refused('invalid_state', [{ table: 'genres' }], apply('first-edition-package')),
    draftInfo('main', { changes: false }),
  ],
);

// A copy of a package with the first row line of `table` edited (`uidOf`: the uid of another table's first row), sealed again.
function edited(
  pkg: { dir: string },
  to: string,
  table: string,
  edit: (row: any, uidOf: (t: string) => string) => any,
) {
  const dir = `${pkg.dir}-${to}`;
  cpSync(pkg.dir, dir, { recursive: true });
  const part = (t: string) => join(dir, 'rows', t, readdirSync(join(dir, 'rows', t))[0]);
  const uidOf = (t: string) => JSON.parse(readFileSync(part(t), 'utf8').split('\n')[0]).uid;
  const [first, ...rest] = readFileSync(part(table), 'utf8').split('\n');
  writeFileSync(part(table), [JSON.stringify(edit(JSON.parse(first), uidOf)), ...rest].join('\n'));
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const digest = (bytes: Buffer | string) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  for (const p of manifest.parts) {
    const bytes = readFileSync(join(dir, p.path));
    Object.assign(p, { size: bytes.length, digest: digest(bytes) });
  }
  const text = JSON.stringify(manifest, null, 2);
  writeFileSync(join(dir, 'manifest.json'), text);
  return { e: { dir, digest: digest(text) }, m: undefined };
}

void test('apply refused: a package row whose uid a row of another table holds; a row line without a uid', async () => {
  const s = await session();
  await s.do(
    table('books', obj({ title: str })),
    table('reviews', obj({ text: str })),
    put('books', 'war-and-peace', { title: 'War and Peace' }),
    put('reviews', 'praise', { text: 'Long, good' }),
    commit({ label: 'catalogue' }),
    exportTo(rev('catalogue'), 'catalogue-package'),
    project('bookshop'),
    importFrom('catalogue-package'),
    commit(),
  );
  const pkg = s.label('catalogue-package').e;
  const moved = (row: object, uidOf: (t: string) => string) => ({ ...row, uid: uidOf('books'), id: 'new-review' });
  s.labels.set('moved-package', edited(pkg, 'moved', 'reviews', moved));
  s.labels.set(
    'broken-package',
    edited(pkg, 'broken', 'reviews', ({ uid: _, ...row }) => row),
  );
  await s.do(
    refused('exists', [{ table: 'reviews', id: 'new-review' }], apply('moved-package', { rowsOf: ['reviews'] })),
    refused('invalid_data', [{ table: 'reviews' }], apply('broken-package')),
    draftInfo('main', { changes: false }),
  );
  await s.end();
});

// Regression: an apply that makes a field a link to a table neither side has refuses it as a dangling reference, also when
// the table holding the field has no rows.
void test('apply refused: a link to a table neither the package nor the target has, on an empty table', async () => {
  const s = await session();
  await s.do(
    project('source'),
    table('people', obj({ name: str })),
    table('orders', obj({ owner: link('people') })),
    commit({ label: 'release' }),
    exportTo(rev('release'), 'release-package'),
    project('shop'),
    table('orders', obj({ owner: str })),
    commit(),
  );
  s.labels.set('no-people-package', withoutTable(s.label('release-package').e, 'no-people', 'people'));
  await s.do(refused('dangling_ref', undefined, apply('no-people-package')), draftInfo('main', { changes: false }));
  await s.end();
});

// A copy of a package without `table`'s catalog line and rows, sealed again.
function withoutTable(pkg: { dir: string }, to: string, table: string) {
  const dir = `${pkg.dir}-${to}`;
  cpSync(pkg.dir, dir, { recursive: true });
  const catalogPath = join(dir, 'catalog.ndjson');
  const lines = readFileSync(catalogPath, 'utf8').split('\n');
  writeFileSync(catalogPath, lines.filter((l) => !l || JSON.parse(l).name !== table).join('\n'));
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  manifest.parts = manifest.parts.filter((p: { table?: string }) => p.table !== table);
  const digest = (bytes: Buffer | string) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  for (const p of manifest.parts) {
    const bytes = readFileSync(join(dir, p.path));
    Object.assign(p, { size: bytes.length, digest: digest(bytes) });
    if (p.kind === 'catalog') {
      p.lines = bytes.toString().split('\n').filter(Boolean).length;
    }
  }
  const text = JSON.stringify(manifest, null, 2);
  writeFileSync(join(dir, 'manifest.json'), text);
  return { e: { dir, digest: digest(text) }, m: undefined };
}

// The package is the positional `dir` and `digest`: members of those names in the options do not replace them.
chain('apply: the positional package wins over a dir and digest in the options', [
  project('publisher'),
  table('books', obj({ title: str })),
  put('books', 'war-and-peace', { title: 'War and Peace' }),
  commit({ label: 'first-edition' }),
  exportTo(rev('first-edition'), 'first-edition-package'),
  put('books', 'war-and-peace', { title: 'War and Peace (revised)' }),
  commit({ label: 'second-edition' }),
  exportTo(rev('second-edition'), 'second-edition-package'),
  project('bookshop'),
  importFrom('first-edition-package'),
  commit(),
  apply('second-edition-package', { dir: '/no/such/package', digest: 'sha256:0' } as Record<string, unknown>),
  rows(draft(), 'books', { 'war-and-peace': { title: 'War and Peace (revised)' } }),
]);
