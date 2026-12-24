// Compare: every `diff` read also walks compare in pages of 2 and needs the same changes (the adapter), here on every pair
// of points after a table is deleted in the Draft, created on one side, renamed; then field points with their origins.
import { chain } from '../dsl/run.ts';
import {
  commit,
  compare,
  deleteTable,
  diff,
  draft,
  fork,
  head,
  migrate,
  on,
  put,
  putMany,
  remove,
  removeMany,
  rename,
  renameTable,
  rev,
  table,
  type Point,
} from '../dsl/actions.ts';
import { arr, formula, link, num, obj, str } from '../dsl/schema.ts';

const rowsOf = (...ids: string[]) => ids.map((id) => ({ id, data: { name: id } }));
const pairs = (...points: Point[]) => points.flatMap((p) => points.map((q) => diff(p, q)));
const named = obj({ name: str });
chain('compare lists what diff lists: a table deleted in the Draft, created on one side, renamed', [
  ...['books', 'authors', 'shelves'].map((t) => table(t, named)),
  putMany('books', rowsOf('book-1', 'book-2', 'book-3', 'book-4')),
  putMany('authors', rowsOf('author-1', 'author-2')),
  putMany('shelves', rowsOf('shelf-1', 'shelf-2', 'shelf-3')),
  commit({ label: 'first-release' }),
  fork('feature', rev('first-release')),
  on(
    'feature',
    put('books', 'book-5', { name: 'on the feature branch' }),
    table('notes', named),
    putMany('notes', rowsOf('note-1', 'note-2')),
    commit(),
  ),
  put('books', 'book-9', { name: 'draft only' }),
  put('books', 'book-1', { name: 'edited' }),
  put('shelves', 'shelf-1', { name: 'before' }),
  deleteTable('books'),
  renameTable('authors', 'writers'),
  put('writers', 'author-1', { name: 'edited' }),
  rename('writers', 'author-2', 'author-3'),
  table('covers', named),
  putMany('covers', rowsOf('cover-1', 'cover-2', 'cover-3')),
  put('shelves', 'shelf-3', { name: 'after' }),
  remove('shelves', 'shelf-2'),
  table('scratch', named),
  put('scratch', 'scratch-row', { name: 'short-lived' }),
  deleteTable('scratch'),
  pairs(head(), draft(), head('feature')),
  commit({ label: 'second-release' }),
  table('books', named),
  putMany('books', rowsOf('book-1', 'book-2')),
  put('shelves', 'shelf-1', { name: 'again' }),
  pairs(rev('first-release'), rev('second-release'), draft(), draft('feature')),
]);

const absent = undefined;
const shape = { oneOf: [obj({ kind: { const: 'box' }, width: num }), obj({ kind: { const: 'tube' }, radius: num })] };
const supplier = link('suppliers', { nullable: true, onRemove: 'clear' });
const crate = (color: string, tags: string[], attrs: object, width: number) => ({
  specs: { color },
  tags,
  attrs,
  shape: { kind: 'box', width },
});
chain('compare: points by path, arrays by position, a union whole; origins; a reverse read is unknown', [
  table('suppliers', obj({ name: str })),
  table(
    'parts',
    obj({ specs: obj({ color: str }), tags: arr(str), attrs: { type: 'object', additionalProperties: str }, shape }),
  ),
  table('products', obj({ code: str, qty: num, total: formula('qty * 2'), supplier, maker: link('suppliers') })),
  putMany('suppliers', [
    { id: 'acme', data: { name: 'acme' } },
    { id: 'bolt', data: { name: 'bolt' } },
  ]),
  put('parts', 'crate', crate('red', ['acme', 'bolt'], { finish: 'matte' }, 1)),
  putMany('products', [
    { id: 'pen', data: { code: '1', qty: 1, supplier: 'acme', maker: 'bolt' } },
    { id: 'pencil', data: { code: '1.50', qty: 1, supplier: 'bolt', maker: 'bolt' } },
  ]),
  commit(),
  put('parts', 'crate', crate('blue', ['acme', 'Bolt', 'cog'], { grip: 'rubber' }, 2)),
  migrate([
    { op: 'cast', table: 'products', path: ['code'], to: 'number' },
    { op: 'move', table: 'products', path: ['qty'], to: ['count'] },
  ]),
  rename('suppliers', 'bolt', 'bolt-works'),
  remove('suppliers', 'acme'),
  put('products', 'pen', { code: 1, count: 3, supplier: null, maker: 'bolt-works' }),
  compare(
    head(),
    draft(),
    {},
    {
      products: { ops: ['cast', 'move'] },
      'products/pen': {
        code: ['1', 1, 'migration'],
        count: [1, 3, 'authored'],
        supplier: ['acme', null, 'removal'],
        total: [2, 6, 'formula'],
      },
      'products/pencil': { code: ['1.50', 1.5, 'migration'] },
      'parts/crate': {
        'attrs.grip': [undefined, 'rubber', 'authored'],
        'attrs.finish': ['matte', undefined, 'authored'],
        shape: [{ kind: 'box', width: 1 }, { kind: 'box', width: 2 }, 'authored'],
        'specs.color': ['red', 'blue', 'authored'],
        'tags.1': ['bolt', 'Bolt', 'authored'],
        'tags.2': [undefined, 'cog', 'authored'],
      },
      'suppliers/bolt-works': { from: 'bolt' },
      'suppliers/acme': { kind: 'removed', '': [{ name: 'acme' }, undefined, 'authored'] },
    },
  ),
  compare(
    draft(),
    head(),
    {},
    {
      products: { diverged: true },
      'products/pen': {
        qty: [absent, 1, '?'],
        code: [1, '1', '?'],
        count: [3, absent, '?'],
        supplier: [null, 'acme', '?'],
        total: [6, 2, '?'],
      },
      'products/pencil': { qty: [absent, 1, '?'], code: [1.5, '1.50', '?'], count: [1, absent, '?'] },
      'parts/crate': {
        'attrs.grip': ['rubber', absent, '?'],
        'attrs.finish': [absent, 'matte', '?'],
        shape: [{ kind: 'box', width: 2 }, { kind: 'box', width: 1 }, '?'],
        'specs.color': ['blue', 'red', '?'],
        'tags.1': ['Bolt', 'bolt', '?'],
        'tags.2': ['cog', absent, '?'],
      },
      'suppliers/bolt': { from: 'bolt-works' },
      'suppliers/acme': { kind: 'added', '': [absent, { name: 'acme' }, '?'] },
    },
  ),
]);

chain('compare: a move onto a removed field is not aligned; a number JS cannot hold shows as its JSON text', [
  table('measures', obj({ length: num, width: num, serial: str })),
  put('measures', 'sample', { length: 7, width: 9, serial: '9007199254740993' }),
  commit(),
  migrate([{ op: 'cast', table: 'measures', path: ['serial'], to: 'number' }]),
  commit({ label: 'after-cast' }),
  migrate([
    { op: 'remove', table: 'measures', path: ['width'] },
    { op: 'move', table: 'measures', path: ['length'], to: ['width'] },
  ]),
  put('measures', 'sample', { width: 7, serial: 9007199254740992 }),
  compare(
    rev('after-cast'),
    draft(),
    {},
    {
      measures: { ops: ['remove', 'move'] },
      'measures/sample': {
        length: [7, absent, '?'],
        width: [9, 7, '?'],
        serial: ['9007199254740993', 9007199254740992, '?'],
      },
    },
  ),
]);

// Compare is walked in pages over three tables (changes, renames, removals, a row written in three revisions, a
// rename-only migration of 300 rows); every page joins to what diff lists, no change twice.
const counted = obj({ count: num });
const numbered = (fruit: string, from: number, to: number, base = 0) =>
  Array.from({ length: to - from }, (_, i) => ({ id: `${fruit}-${from + i}`, data: { count: base + from + i } }));
const ids = (fruit: string, from: number, to: number) => numbered(fruit, from, to).map((r) => r.id);
chain('compare: pages over 600 rows of three tables, renamed, removed, migrated and rewritten, equal diff', [
  ...['apples', 'bananas', 'cherries'].map((fruit) => table(fruit, counted)),
  putMany('apples', numbered('apple', 0, 300)),
  putMany('bananas', numbered('banana', 0, 200)),
  putMany('cherries', numbered('cherry', 0, 100)),
  commit({ label: 'harvest' }),
  putMany('bananas', numbered('banana', 0, 100, 1000)),
  ...ids('banana', 100, 120).map((id) => rename('bananas', id, `ripe-${id}`)),
  removeMany('bananas', ids('banana', 120, 150)),
  put('cherries', 'sour-cherry', { count: 1 }),
  commit(),
  migrate([{ table: 'apples', op: 'move', path: ['count'], to: ['weight'] }]),
  put('cherries', 'sour-cherry', { count: 2 }),
  commit(),
  put('cherries', 'sour-cherry', { count: 3 }),
  putMany('cherries', numbered('cherry', 0, 50, 1000)),
  removeMany('cherries', ids('cherry', 50, 100)),
  diff(rev('harvest'), draft()),
]);

// Regression and feature tests (counted apart): coverage gaps, to the end of the file.
import { refused } from '../dsl/actions.ts';
chain('compare narrowed to some tables lists only their changes; a table neither point has is not_found', [
  table('books', obj({ title: str })),
  table('genres', obj({ name: str })),
  put('books', 'war-and-peace', { title: 'War' }),
  put('genres', 'novel', { name: 'Novel' }),
  commit({ label: 'opened' }),
  put('books', 'war-and-peace', { title: 'War and Peace' }),
  put('genres', 'novel', { name: 'Novels' }),
  compare(
    rev('opened'),
    draft(),
    { tables: ['genres'] },
    { 'genres/novel': { name: ['Novel', 'Novels', 'authored'] } },
  ),
  refused('not_found', undefined, compare(rev('opened'), draft(), { tables: ['no-such-table'] })),
]);
