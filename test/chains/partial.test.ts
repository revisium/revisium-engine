// Partial commit across tables (pilot): a selection that would publish a reference to an unpublished row, a row of an
// unpublished table, or one table of a migration over two is refused with incomplete_selection naming what to add.
import { chain } from '../dsl/run.ts';
import {
  commit,
  deleteTable,
  diff,
  draft,
  draftInfo,
  fork,
  head,
  migrate,
  on,
  put,
  putMany,
  remove,
  rename,
  refused,
  result,
  rows,
  renameTable,
  revert,
  revisions,
  see,
  table,
  tables,
} from '../dsl/actions.ts';
import { link, num, obj, str } from '../dsl/schema.ts';

chain('partial commit: one field of a row; a link to an unpublished row is refused', [
  table('users', obj({ name: str })),
  table('docs', obj({ title: str, meta: obj({ note: str, owner: link('users') }) })),
  put('users', 'ann', { name: 'Ann' }),
  put('docs', 'report', { title: 'Q1', meta: { note: 'draft note', owner: 'ann' } }),
  commit({ label: 'before-edit' }),
  put('users', 'bob', { name: 'Bob' }),
  put('docs', 'report', { title: 'Q2', meta: { note: 'draft note', owner: 'bob' } }),
  refused(
    'incomplete_selection',
    [{ table: 'users', id: 'bob' }],
    commit({ select: [{ table: 'docs', id: 'report', path: ['meta'] }] }),
  ),
  commit({ select: [{ table: 'docs', id: 'report', path: ['title'] }], label: 'title-published' }),
  see(head(), 'docs', 'report', { title: 'Q2', meta: { note: 'draft note', owner: 'ann' } }),
  diff(head(), draft(), ['added users/bob', 'changed docs/report']),
  revisions('main', ['title-published', 'before-edit', '?']),
  revert({ select: [{ table: 'docs', id: 'report', path: ['meta', 'owner'] }] }),
  diff(head(), draft(), ['added users/bob']),
]);

chain('partial commit: a row of a new table needs the table; a table linking a new table needs that table', [
  table('users', obj({ name: str })),
  put('users', 'ann', { name: 'Ann' }),
  commit(),
  table('tags', obj({ label: str, by: link('users') })),
  putMany('tags', [
    { id: 'urgent', data: { label: 'Urgent', by: 'ann' } },
    { id: 'later', data: { label: 'Later', by: 'ann' } },
  ]),
  refused('incomplete_selection', [{ table: 'tags' }], commit({ select: [{ table: 'tags', id: 'urgent' }] })),
  table('authors', obj({ name: str })),
  table('books', obj({ author: link('authors') })),
  refused('incomplete_selection', [{ table: 'authors' }], commit({ select: [{ table: 'books' }] })),
  commit({ select: [{ table: 'books' }, { table: 'authors' }, { table: 'tags' }] }),
  tables(head(), ['authors', 'books', 'tags', 'users']),
]);

chain('partial commit: a migration over two tables is published whole or refused, naming the omitted table', [
  table('users', obj({ name: str })),
  table('tags', obj({ label: str })),
  put('users', 'bob', { name: 'bob' }),
  put('tags', 'urgent', { label: 'Urgent' }),
  table('docs', obj({ title: str })),
  commit(),
  migrate([
    { op: 'add', table: 'users', path: ['age'], schema: num, default: 0 },
    { op: 'add', table: 'tags', path: ['weight'], schema: num, default: 1 },
  ]),
  put('docs', 'report', { title: 'report' }),
  refused(
    'incomplete_selection',
    [{ table: 'users' }, { table: 'tags' }],
    commit({ select: [{ table: 'users', id: 'bob' }] }),
  ),
  refused(
    'incomplete_selection',
    [{ table: 'users' }, { table: 'tags' }],
    commit({ select: [{ table: 'users', id: 'bob', path: ['age'] }] }),
  ),
  refused('incomplete_selection', [{ table: 'tags' }], commit({ select: [{ table: 'users' }] })),
  commit({ select: [{ table: 'docs', id: 'report' }] }),
  see(head(), 'users', 'bob', { name: 'bob' }),
  see(draft(), 'users', 'bob', { name: 'bob', age: 0 }),
  refused('migration_pending', undefined, migrate([{ op: 'remove', table: 'users', path: ['age'] }])),
  commit({ select: [{ table: 'users' }, { table: 'tags' }] }),
  see(head(), 'tags', 'urgent', { label: 'Urgent', weight: 1 }),
]);

chain('partial commit after a full revert takes a number of its own block, never the number of a neighbour Draft', [
  table('notes', obj({ title: str })),
  putMany('notes', [
    { id: 'monday', data: { title: 'monday' } },
    { id: 'tuesday', data: { title: 'tuesday' } },
  ]),
  commit(),
  fork('left', head()),
  fork('right', head()),
  on('left', put('notes', 'monday', { title: 'left' })),
  on('right', revert(), put('notes', 'monday', { title: 'right-1' }), put('notes', 'tuesday', { title: 'right-2' })),
  on('right', commit({ select: [{ table: 'notes', id: 'monday' }] })),
  on('left', commit()),
]);

chain('partial: a name selects the table the Draft holds; the table it took the name from goes along', [
  table('books', obj({ title: str })),
  put('books', 'old-book', { title: 'Dune' }),
  commit(),
  deleteTable('books'),
  table('books', obj({ pages: num })),
  put('books', 'new-book', { pages: 1 }),
  commit({ select: [{ table: 'books', id: 'new-book' }, { table: 'books' }] }),
  see(head(), 'books', 'new-book', { pages: 1 }),
  see(head(), 'books', 'old-book'),
  diff(head(), draft(), []),
  renameTable('books', 'shelf'),
  table('books', obj({ title: str })),
  put('books', 'third-book', { title: 'Emma' }),
  commit({ select: [{ table: 'books' }] }),
  tables(head(), ['books', 'shelf']),
  see(head(), 'shelf', 'new-book', { pages: 1 }),
  diff(head(), draft(), []),
  deleteTable('books'),
  table('books', obj({ isbn: str })),
  revert({ select: [{ table: 'books' }] }), // the new table goes; the deletion stays
  tables(draft(), ['shelf']),
  diff(head(), draft(), ['removed books', 'removed books/third-book']),
  revert(),
  renameTable('shelf', 'vault'),
  table('shelf', obj({ isbn: str })),
  revert({ select: [{ table: 'vault' }] }), // back to z: the new z goes along
  diff(head(), draft(), []),
]);

// Regression and feature tests (counted apart): ids held twice and kept versions, to the end of the file.
// A partial commit of a renamed row takes along the removed holder of its id (as tables do), listed in the result
// and the dry run; a partial revert that would leave an id held twice is refused, naming the other holder.
chain('partial: a partial commit takes along the holder of its id; a revert that would hold an id twice is refused', [
  table('notes', obj({ title: str })),
  putMany('notes', [
    { id: 'a', data: { title: 'first' } },
    { id: 'b', data: { title: 'second' } },
  ]),
  commit(),
  remove('notes', 'b'),
  rename('notes', 'a', 'b'),
  commit({ select: [{ table: 'notes', id: 'b' }], dry: true }),
  result([{ table: 'notes', id: 'b' }]),
  draftInfo('main', { changes: true }), // the dry run kept nothing
  rows(head(), 'notes', { a: { title: 'first' }, b: { title: 'second' } }),
  commit({ select: [{ table: 'notes', id: 'b' }] }), // the model checks the listed take-along
  rows(head(), 'notes', { b: { title: 'first' } }),
  diff(head(), draft(), []),
  rename('notes', 'b', 'a'),
  put('notes', 'b', { title: 'third' }),
  refused('incomplete_selection', [{ table: 'notes', id: 'b' }], revert({ select: [{ table: 'notes', id: 'a' }] })),
  revert({
    select: [
      { table: 'notes', id: 'a' },
      { table: 'notes', id: 'b' },
    ],
  }),
  diff(head(), draft(), []),
]);

// A partial commit moves versions, it does not change them: a token read before it still matches.
chain('partial: a version read before a partial commit of its row is still expected after it', [
  table('notes', obj({ title: str })),
  putMany('notes', [
    { id: 'monday', data: { title: 'Monday' } },
    { id: 'tuesday', data: { title: 'Tuesday' } },
  ]),
  commit(),
  put('notes', 'monday', { title: 'Monday, edited' }, { label: 'as-read' }),
  put('notes', 'tuesday', { title: 'Tuesday, edited' }),
  commit({ select: [{ table: 'notes', id: 'monday' }] }),
  put('notes', 'monday', { title: 'Monday, again' }, { expect: 'as-read' }),
  see(draft(), 'notes', 'monday', { title: 'Monday, again' }),
]);

// Coverage gaps: selected fields that alone make the row invalid; a whole migration selected.
const nullableMeta = { ...obj({ width: num, height: num }), type: ['object', 'null'] };
chain('partial commit: one member of an object the Head holds as null is refused, naming the row', [
  table('photos', obj({ size: nullableMeta })),
  put('photos', 'sunset', { size: null }),
  commit(),
  put('photos', 'sunset', { size: { width: 640, height: 480 } }),
  refused(
    'incomplete_selection',
    [{ table: 'photos', id: 'sunset' }],
    commit({ select: [{ table: 'photos', id: 'sunset', path: ['size', 'width'] }] }),
  ),
  commit({ select: [{ table: 'photos', id: 'sunset', path: ['size'] }] }),
]);

chain('partial commit and revert: every migrated table selected takes the migration along; other changes stay', [
  table('books', obj({ title: str })),
  table('genres', obj({ name: str })),
  put('books', 'war-and-peace', { title: 'War and Peace' }),
  commit(),
  migrate([{ op: 'add', table: 'books', path: ['pages'], schema: num, default: 0 }]),
  put('genres', 'poetry', { name: 'Poetry' }),
  commit({ select: [{ table: 'books' }] }),
  rows(head(), 'books', { 'war-and-peace': { title: 'War and Peace', pages: 0 } }),
  diff(head(), draft(), ['added genres/poetry']),
  migrate([{ op: 'add', table: 'genres', path: ['shelf'], schema: str, default: '' }]), // no migration left pending
  revert({ select: [{ table: 'genres' }] }),
  migrate([{ op: 'add', table: 'books', path: ['year'], schema: num, default: 0 }]), // none left after the revert either
]);
