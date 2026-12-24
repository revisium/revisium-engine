// Queries, indexes and search with literals: the query language over a point, admission of a big table by declared
// indexes (`scanLimit` lowered to 50), readiness, search words.
import { chain } from '../dsl/run.ts';
import {
  commit,
  count,
  draft,
  ensureIndex,
  find,
  fork,
  head,
  indexes,
  migrate,
  on,
  patchSchema,
  put,
  putMany,
  query,
  rev,
  refused,
  remove,
  removeMany,
  search,
  setSchema,
  settle,
  table,
} from '../dsl/actions.ts';
import { arr, link, num, obj, str } from '../dsl/schema.ts';

const nullableNumber = { type: ['number', 'null'] };
const id = (i: number) => `m${String(i).padStart(2, '0')}`;
const rows = (n: number, data: (i: number) => object) =>
  Array.from({ length: n }, (_, i) => ({ id: id(i), data: data(i) }));
const where = (path: string, f: object) => ({ where: { data: { path, ...f } } });
const by = (path: string, direction = 'asc', take?: number) => ({ orderBy: { data: { path, direction } }, take });
const ix = (...fields: string[][][]) => ({ 'x-indexes': fields.map((f) => ({ fields: f })) });
const long = 'x'.repeat(210);

chain('queries on a small table: filters, numeric and null sorts, paging; a removed row is not listed', [
  table('scores', obj({ points: nullableNumber, team: str })),
  putMany('scores', [
    { id: 'ann', data: { points: 10, team: 'red' } },
    { id: 'bob', data: { points: 9, team: 'blue' } },
    { id: 'cid', data: { points: null, team: 'red' } },
    { id: 'dan', data: { points: 1, team: 'green' } },
  ]),
  query(draft(), 'scores', by('points'), ['dan', 'bob', 'ann', 'cid']),
  query(draft(), 'scores', { ...where('team', { equals: 'red' }), ...by('points', 'desc') }, ['cid', 'ann']),
  count(draft(), 'scores', { data: { path: 'team', equals: 'red' } }, 2),
  commit(),
  remove('scores', 'bob'),
  query(draft(), 'scores', by('points'), ['dan', 'ann', 'cid']),
  query(draft(), 'scores', { ...by('points'), take: 2, after: 'dan' }, ['ann', 'cid']),
  query(
    draft(),
    'scores',
    { orderBy: [{ data: { path: 'team' } }, { data: { path: 'points', direction: 'desc' } }], after: 'dan', take: 2 },
    ['cid', 'ann'],
  ), // two sort keys: the cursor compares both, then the id; nulls first descending
  count(draft(), 'scores', {}, 3),
  count(head(), 'scores', {}, 4),
]);

chain(
  'indexes on a big table: declared entries serve filters and sorts; other shapes are refused; entries follow renames',
  [
    table('warehouses', obj({ size: num })),
    put('warehouses', 'main-store', { size: 1 }),
    refused(
      'unsupported',
      undefined,
      table('unique-index', { ...obj({ sku: num }), 'x-indexes': [{ fields: [['sku']], unique: true }] }),
    ),
    refused(
      'unsupported',
      undefined,
      table('four-indexes', {
        ...obj({ width: num, height: num, depth: num, weight: num }),
        ...ix([['width'], ['height'], ['depth'], ['weight']]),
      }),
    ),
    table('products', {
      ...obj({ rank: num, name: str, code: str, tags: arr(str), stockedAt: link('warehouses'), serial: num }),
      ...ix([['rank']], [['name']], [['code']], [['tags', '*']], [['serial']]),
    }),
    putMany(
      'products',
      rows(60, (i) => ({
        rank: i % 7,
        name: ['B', 'a'][i] ?? `rank${i}`,
        code: i < 3 ? long + (2 - i) : `code${i}`,
        tags: [`t${i % 3}`],
        stockedAt: 'main-store',
        serial: i,
      })),
    ),
    settle(), // the declared indexes build in a job of their own (createTable's `pending`)
    query(draft(), 'products', { ...where('rank', { equals: 3 }), take: 3 }, ['m03', 'm10', 'm17']),
    query(draft(), 'products', { ...where('name', { lt: 'a' }), ...by('name') }, ['m00']), // code-point order
    query(draft(), 'products', by('name', 'asc', 2), ['m00', 'm01']),
    query(draft(), 'products', { ...where('code', { gt: long }), ...by('code') }, ['m00', 'm01', 'm02']), // keys: 200 characters, then id
    query(draft(), 'products', by('stockedAt', 'asc', 2), ['m00', 'm01']), // a link sort alone
    refused(
      'scan_refused',
      undefined,
      query(draft(), 'products', {
        where: { OR: [{ data: { path: 'rank', equals: 1 } }, { data: { path: 'rank', equals: 2 } }] },
      }),
    ),
    refused('scan_refused', undefined, query(draft(), 'products', where('rank', { equals: null }))),
    refused('scan_refused', undefined, query(draft(), 'products', where('name', { equals: 'a', mode: 'insensitive' }))),
    refused('scan_refused', undefined, query(draft(), 'products', where('tags', { array_contains: ['t1'] }))),
    refused('scan_refused', undefined, query(draft(), 'products', { where: { id: { contains: '1' } } })),
    refused(
      'scan_refused',
      undefined,
      query(draft(), 'products', { ...where('stockedAt', { equals: 'main-store' }), ...by('stockedAt') }),
    ),
    refused('in_use', [{ table: 'products' }], migrate([{ table: 'products', op: 'remove', path: ['serial'] }])), // its entry stays
    refused('scan_refused', undefined, count(draft(), 'products', { data: { path: 'tags', array_contains: ['t1'] } })),
    ensureIndex('products', ['serial']),
    indexes(draft(), 'products'),
    commit(),
    patchSchema('products', [{ op: 'move', from: '/properties/name', path: '/properties/title' }]), // the entry follows
    settle(), // its rebuild is in the save's `pending`
    query(draft(), 'products', by('title', 'asc', 1), ['m00']),
    commit(),
    migrate([{ table: 'products', op: 'cast', path: ['rank'], to: 'string' }]),
    settle(), // the cast field's index rebuilds after the save (its `pending`)
    put('products', 'text-rank', { rank: 'abc', title: 'x', code: 'x', tags: [], stockedAt: 'main-store', serial: 0 }),
    query(draft(), 'products', by('rank', 'desc', 1), ['text-rank']),
  ],
  { scanLimit: 50 },
);

chain(
  'search: whole words of values at a point, per table; a big table needs a search index and a narrow word',
  [
    table('products', { ...obj({ name: str, price: num }), 'x-indexes': [{ kind: 'search' }] }),
    table('pages', obj({ text: str })),
    table('events', obj({ message: str })),
    put('products', 'walnut-table', { name: 'walnut table', price: 5 }),
    put('pages', 'walnut-page', { text: 'Walnut' }),
    commit(),
    put('products', 'oak-chair', { name: 'oak chair', price: 5 }),
    fork('side', head()),
    on('side', put('products', 'oak-bench', { name: 'oak bench', price: 1 })),
    on('side', ensureIndex('products', ['price'])), // a build on another branch
    search(head(), 'oak', {}, []),
    search(draft(), 'oak', {}, ['products/oak-chair']),
    search(draft(), 'walnut', {}, ['pages/walnut-page', 'products/walnut-table']),
    search(draft(), 'walnut', { tables: ['products'] }, ['products/walnut-table']),
    search(draft(), 'price', {}, []),
    setSchema('products', { ...obj({ name: str, price: num, note: str }), 'x-indexes': [{ kind: 'search' }] }),
    putMany(
      'events',
      rows(60, (i) => ({ message: `common w${i}` })),
    ),
    refused('scan_refused', undefined, search(draft(), 'w7', { tables: ['events'] })),
    setSchema('events', { ...obj({ message: str }), 'x-indexes': [{ kind: 'search' }] }),
    settle(), // the build is in the save's `pending`
    search(draft(), 'w7', { tables: ['events'] }, ['events/m07']),
    refused('scan_refused', undefined, search(draft(), 'common', { tables: ['events'] })),
  ],
  { scanLimit: 50 },
);

// A cast in the Draft: the Draft sorts the field as text, the revision before it as a number.
chain('queries: a field cast to text sorts as text in the Draft and as a number at the revision before', [
  table('parcels', obj({ weight: num })),
  putMany('parcels', [
    { id: 'heavy', data: { weight: 10 } },
    { id: 'light', data: { weight: 9 } },
    { id: 'medium', data: { weight: 9.5 } },
  ]),
  commit({ label: 'weighed' }),
  migrate([{ op: 'cast', table: 'parcels', path: ['weight'], to: 'string' }]),
  query(draft(), 'parcels', by('weight'), ['heavy', 'light', 'medium']),
  query(rev('weighed'), 'parcels', by('weight'), ['light', 'medium', 'heavy']),
]);

// Regression and feature tests (counted apart): coverage gaps, to the end of the file.
const shelved = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `book-${String(i).padStart(2, '0')}`,
    data: { title: `Book ${i}`, shelf: i % 2 ? 'south-wing' : 'north-wing' },
  }));
const byShelf = (direction: string, after: string) => ({
  orderBy: { data: { path: 'shelf', direction } },
  take: 2,
  after,
});
// Through the link: by the shelf's id, then the book's id, in the sort's direction.
chain(
  'queries: a big table sorted through a link pages after a cursor, both ways',
  [
    table('shelves', obj({ floor: str })),
    put('shelves', 'north-wing', { floor: 'first' }),
    put('shelves', 'south-wing', { floor: 'second' }),
    table('books', obj({ title: str, shelf: link('shelves') })),
    putMany('books', shelved(60)),
    settle(), // the link index builds in a job of its own
    query(draft(), 'books', byShelf('asc', 'book-58'), ['book-01', 'book-03']),
    query(draft(), 'books', byShelf('desc', 'book-03'), ['book-01', 'book-58']),
    refused('not_found', undefined, query(draft(), 'books', byShelf('asc', 'missing-book'))),
  ],
  { scanLimit: 50 },
);

const notes = [table('notes', obj({ text: str })), put('notes', 'reminder', { text: 'Call' })];
const sorted = (data: object) => query(draft(), 'notes', { orderBy: { data } });
chain('queries: a sort by an aggregation over an array; a filter operator the query library does not know is refused', [
  table('playlists', obj({ ratings: arr(num) })),
  put('playlists', 'evening', { ratings: [3, 9] }),
  put('playlists', 'morning', { ratings: [5, 6] }),
  query(draft(), 'playlists', { orderBy: { data: { path: 'ratings[*]', aggregation: 'max', direction: 'desc' } } }, [
    'evening',
    'morning',
  ]),
  ...notes,
  refused('unsupported', undefined, query(draft(), 'notes', { where: { data: { path: 'text', near: 'Call' } } })),
]);
chain('queries: a sort direction other than asc or desc is refused', [
  ...notes,
  refused('unsupported', undefined, sorted({ path: 'text', direction: 'sideways' })),
]);
chain('queries: a malformed sort path, and an aggregation over a value that is no array, are refused', [
  ...notes,
  refused('unsupported', undefined, sorted({ path: 'text[' })),
  refused('unsupported', undefined, sorted({ path: '[*]', aggregation: 'min' })),
]);

// Regression: the library writes a field name into the SQL as text. A key that closes the quoted
// name ran as SQL (every row matched; a bulk removal removed them all); now any key but id and data is refused.
const injected = 'id" is not null or "id';
chain('injection: a filter key other than id or data is refused in a query, a count, a bulk change and find', [
  ...notes,
  table('albums', obj({ cover: { $ref: 'builtin:File' } })),
  put('albums', 'spring', { cover: { fileId: 'spring-cover' } }),
  refused('unsupported', undefined, query(draft(), 'notes', { where: { [injected]: 'none' } })),
  refused('unsupported', undefined, count(draft(), 'notes', { [injected]: 'none' })),
  refused('unsupported', undefined, removeMany('notes', { where: { [injected]: 'none' } })),
  refused('unsupported', undefined, find(draft(), 'builtin:File', { where: { [injected]: 'none' } })),
]);
chain('injection: a sort key other than id or data is refused', [
  ...notes,
  refused('unsupported', undefined, query(draft(), 'notes', { orderBy: { 'id" desc, "id': 'asc' } })),
]);
chain('injection: a malformed filter path is refused', [
  ...notes,
  refused('unsupported', undefined, query(draft(), 'notes', { where: { data: { path: 'text[', equals: 'Call' } } })),
]);
// The library leaves out a sort it cannot build (an unknown aggregation, a path on the id): the rows came in id order.
chain('injection: a sort the query library cannot build is refused', [
  table('playlists', obj({ ratings: arr(num) })),
  put('playlists', 'evening', { ratings: [3, 9] }),
  refused(
    'unsupported',
    undefined,
    query(draft(), 'playlists', { orderBy: { data: { path: 'ratings', aggregation: 'sum' } } }),
  ),
  refused('unsupported', undefined, query(draft(), 'playlists', { orderBy: { id: { path: 'ratings' } } })),
]);

// A count takes no sort: on a big table a ready ordered index serves its range on the entry's last field.
const priced = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `item-${String(i).padStart(2, '0')}`,
    data: { price: i, weight: i, aisle: `a${i % 2}` },
  }));
const range = (path: string, f: object) => ({ AND: [{ data: { path, ...f } }] });
chain(
  'counts on a big table: a range served by a ready ordered index is counted; a range no index serves is refused',
  [
    table('stock', { ...obj({ price: num, weight: num, aisle: str }), ...ix([['price']], [['aisle'], ['price']]) }),
    putMany('stock', priced(60)),
    remove('stock', 'item-15'),
    settle(), // the declared indexes build in a job of their own
    count(draft(), 'stock', { data: { path: 'price', gte: 10, lt: 20 } }, 9),
    count(
      draft(),
      'stock',
      { AND: [{ data: { path: 'aisle', equals: 'a1' } }, { data: { path: 'price', gt: 50 } }] },
      5,
    ),
    count(draft(), 'stock', range('price', { lte: 2 }), 3),
    refused('scan_refused', undefined, count(draft(), 'stock', { data: { path: 'weight', gte: 10, lt: 20 } })),
  ],
  { scanLimit: 50 },
);

// ensureIndex takes no branch and builds an index of its own; admission uses only declared entries (`x-indexes`), so a
// big table still refuses the query it would serve, on every branch.
chain(
  'ensureIndex: its index admits no query; a big table needs a declared entry, on every branch',
  [
    table('parts', obj({ weight: num })),
    putMany(
      'parts',
      rows(60, (i) => ({ weight: i % 5 })),
    ),
    commit(),
    fork('side', head()),
    ensureIndex('parts', ['weight']),
    refused('scan_refused', undefined, query(draft(), 'parts', { ...where('weight', { equals: 3 }), take: 2 })),
    refused('scan_refused', undefined, query(draft('side'), 'parts', { ...where('weight', { equals: 3 }), take: 2 })),
    patchSchema('parts', [{ op: 'add', path: '/x-indexes', value: [{ fields: [['weight']] }] }]),
    settle(),
    query(draft(), 'parts', { ...where('weight', { equals: 3 }), take: 2 }, ['m03', 'm08']),
  ],
  { scanLimit: 50 },
);
