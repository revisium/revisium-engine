# Queries and search

A query reads the rows of one table at a point: a filter and a sort over the row's JSON data, its id and its times,
paged by the last row seen. `count` gives the number of rows a filter matches, `search` finds words across tables, and
`find` lists every value of one definition. A small table answers every query. A big table answers only through a ready
index that its schema declares.

Back to [How the engine works](../ARCHITECTURE.md). Methods, every operator and the refusals:
[API reference §8](../API.md#8-queries-search-indexes).

## Example: a filter, a sort, two pages

```ts
import { create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!);
await engine.init();
await engine.createProject('shop');
const shop = await engine.project('shop');
await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['name', 'category', 'price'],
  properties: { name: { type: 'string' }, category: { type: 'string' }, price: { type: 'number' } },
});
await shop.put('main', 'products', 'lamp', { name: 'Desk lamp', category: 'light', price: 25 });
await shop.put('main', 'products', 'bulb', { name: 'LED bulb', category: 'light', price: 4 });
await shop.put('main', 'products', 'spot', { name: 'Ceiling spot', category: 'light', price: 9 });
await shop.put('main', 'products', 'desk', { name: 'Oak desk', category: 'furniture', price: 300 });
const draft = { branch: 'main', at: 'draft' } as const;

const page1 = await shop.query(draft, 'products', {
  where: { data: { path: 'category', equals: 'light' } },
  orderBy: { data: { path: 'price', direction: 'desc' } },
  take: 2,
}); // items lamp (25), spot (9); next: 'spot'
const page2 = await shop.query(draft, 'products', {
  where: { data: { path: 'category', equals: 'light' } },
  orderBy: { data: { path: 'price', direction: 'desc' } },
  take: 2, after: page1.next,
}); // items bulb (4); no next: the last page

await shop.query(draft, 'products', {
  where: { updatedAt: { gte: page1.items[0].updatedAt } }, orderBy: { createdAt: 'asc' },
}); // lamp, bulb, spot, desk
await shop.count(draft, 'products', { where: { data: { path: 'price', lt: 100 } } }); // 3
await shop.count(draft, 'products', { upTo: 2 }); // 3: stopped at upTo + 1
await shop.search(draft, 'desk'); // products/desk ("Oak desk"), products/lamp ("Desk lamp")
```

## Filters and sorts

- A query has four fields: `data` (the row), `id`, `createdAt` and `updatedAt`. Any other key, also inside
  `AND`/`OR`/`NOT`, is `unsupported` before any SQL runs.
- `where` takes a path into the data (`'specs.weight'`, `['specs', 'weight']`, `'tags[*].name'`, `'items[-1]'`) with
  the operators of the query library: equality, ranges, `in`, string matching, `array_contains`, full-text `search`, and
  `AND`/`OR`/`NOT`. Comparisons are type-strict: `'7'` does not equal `7`. The full list is in the
  [API reference](../API.md#8-queries-search-indexes).
- **Row times.** `createdAt` and `updatedAt` filter with the operators of a string field and sort as `{ createdAt:
  'asc' }`. They are the row's times as reads show them, and their text order is time order.
- **Link fields** compare by the id the target row has at the read's point: `equals`, `in`, `not`, `notIn` and null
  tests. The ids are turned into row identities once per query; an unknown id matches nothing. A sort by a scalar link
  sorts by the target's id, and must be the only sort. Any other operator on a link, or a path below one, is
  `unsupported`. See [links](links.md).
- **Formula values** are stored, so they filter and sort like any field: [formulas](formulas.md).
- **Sort order** follows the table schema at the point. A path whose schema has one type, number (also nullable or a
  one-type union), sorts as a number. Anything else sorts as text, by code point, on its first 200 characters.
  `aggregation` (`min`, `max`, `avg`, `first`, `last`) sorts by a value over an array.
- Nulls sort last ascending and first descending. Ties are broken by `id`, in the direction of the last sort, or
  ascending without a sort.

## Paging

- `take` is the page size, 100 by default. The engine reads one row more than the page; when it comes, `next` is the id
  of the page's last row.
- `after: next` reads that row again at the point and starts after its sort values and id: keyset paging, so a page
  costs its rows, not its offset. A cursor row the point does not show is `not_found`.
- Each call reads in one repeatable-read snapshot. Two pages are two snapshots: a row written between them shows in the
  later page if its sort position lies there. A cursor row that changed between pages continues from its new position.
- `search` and `find` page the same way, with a cursor of their own (table and id; table, id and path).

## Big tables and indexes

A table is big when it holds more than `scanLimit` versions, default in [Limits](../API.md#limits) (`create(url, plugins, { scanLimit })`).
Every version counts: old revisions, removed rows and other branches, up to each branch's Draft. A big table answers a
query only when one ready index serves it; otherwise the query is `scan_refused` before it reads a row.

```ts
import { create, type Query } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!, [], { scanLimit: 20 }); // a table is big above 20 versions
// … `products` with 30 rows: category 'light' or 'furniture', price 0–29
const cheapLights: Query = {
  where: { AND: [{ data: { path: 'category', equals: 'light' } }, { data: { path: 'price', lt: 10 } }] },
  orderBy: { data: { path: 'price', direction: 'asc' } },
};
await shop.query(draft, 'products', cheapLights);
// scan_refused: a big table: needs index {"fields":[["category"],["price"]]}: not declared
const saved = await shop.patchSchema('main', 'products', [
  { op: 'add', path: '/x-indexes', value: [{ fields: [['category'], ['price']] }] },
]); // saved.pending = ['4']: the index job; indexes() shows the entry as 'building'
for (const id of saved.pending ?? []) await shop.waitJob(id);
await shop.query(draft, 'products', cheapLights); // p01, p03, p05, p07, p09
```

**Declaring.** `x-indexes` sits at the root of a table schema, never in a definition or a nested node:

- An entry lists 1 to 3 fields. A field is a path as a list of names (`["specs", "weight"]`), `"*"` for array items, or
  a row time by its name (`"createdAt"`). A path through an array must be alone in its entry.
- A field must exist in the schema (else `dangling_ref`) and be a string, number, integer, boolean or link, not a
  dictionary value. Any other shape is `unsupported`.
- `{ "kind": "search" }` alone declares the full-text index that `search` uses.
- Entries follow the moves and renames of the same save. Removing a field an entry names is `in_use`, unless the entry
  is removed in the same save.
- Every link field also has an index of its own; `indexes()` lists it as `implicit`.

**Building.** Declaring is a schema save. The save registers the index and queues a job of kind `index` for the table.
The job builds it with `create index concurrently`, outside any transaction, so rows stay writable. It cannot be
cancelled, and it neither waits for nor holds back the branch's other jobs: [jobs](jobs.md). No call waits for it:
the save names the job in `pending`. `indexes(at, table)` lists the entries, then the implicit ones, each with its
state (`building`, `ready` or `failed`) and the id of its `job`. Every field is a path: a row time as `["createdAt"]`.
The search entry is `{ kind: 'search' }` and has no `fields`.
One physical index covers a table on every branch and revision. A revert that removes a table created in the Draft
drops its indexes.

**Keys.** A text key is the first 200 characters of the value in code-point order; a number key is a float. A value of
another type has a null key. Since a key can lose detail, a served query keeps every condition of the query library
and adds the index's bounds beside them.

**Matching.** A big table serves a query that is an `AND` of field conditions with one of these shapes:

| Shape | Needs |
|---|---|
| no `where` and no sort | nothing: rows in id order |
| conditions on `id` only (`equals`, `in`, `startsWith`, ranges), no data sort | nothing |
| equalities (string, number or boolean) on some fields | an entry that starts with those fields, in any order |
| the above, then one range or a sort on one more field | that field next in the entry; a range needs the sort on its field |
| a count: the above, then one range on one more field | that field next in the entry; a count takes no sort |
| a sort by a scalar link, no `where` | the link's own index |

A sort on a field that also has an equality costs nothing. Anything else is `scan_refused`: `OR`, `NOT`, `in`, `not`,
string matching, `mode: 'insensitive'`, `equals: null`, `array_contains`, an array path, `search`, an aggregation, or
two sorts. Every declared entry that serves the query is tried: a ready one serves it even when a wider entry declared
before it is still building. When none is ready, the message names the first that would serve the query and its state
(`not declared`, `building (job 4)`, `failed`), or says that no single index serves it.

A served query walks the index in its order and stops at the page; it never fetches all matches to sort them.

## Counts

`count(at, table, { where, upTo })` is the number of rows `query(at, table, { where })` would list. It is admitted
like a query, so a big table needs a serving index. A count has no order, so a range needs no sort: equalities on an
entry's leading fields and one range on the next field are counted through that entry. With `upTo`, it walks an index
and stops at `upTo + 1` rows, for a "10,000+" footer. Without `upTo`, it counts every match: its cost grows with the
rows in the range, not with the table.

```ts
// products is big and declares { fields: [['category'], ['price']] }, ready
await shop.count(draft, 'products', {
  where: { AND: [{ data: { path: 'category', equals: 'light' } }, { data: { path: 'price', lt: 100 } }] },
}); // counted through the entry
await shop.count(draft, 'products', { where: { data: { path: 'weight', lt: 5 } } }); // scan_refused: not declared
```

## Search

`search(at, text, { tables, host, after, limit })` finds rows whose string and number values hold all the words of
`text`: whole words, any case, PostgreSQL's `simple` text configuration. Keys, link targets' ids and system fields are
not searched; formula values are.

- Hits are rows as `get` returns them, with their `table`, ordered by table name, then id. `limit` is 100 by default.
- `tables` narrows the search; an unknown name is `not_found`. By default every table but the `host:` ones is searched
  (`host: true` adds them).
- A table with a ready `{ "kind": "search" }` index is searched through it. Tables without one are read whole while
  they hold at most `scanLimit` versions together; otherwise `scan_refused`, naming them, most versions first, with the
  state of their entry.
- The versions that match the words are counted across every branch and revision of the searched tables. More than
  `scanLimit` is `scan_refused`: add a word or narrow `tables`.

## Find by definition

`find(at, definition, { where, tables, after, limit })` lists every value of one definition at the point, as
`{ table, id, version, path, value }`. The definition is a built-in by its ref (`builtin:File`) or a project definition
by its bare name (`Money`).

```ts
await shop.createDefinition('main', 'Money', {
  type: 'object', additionalProperties: false, required: ['amount', 'currency'],
  properties: { amount: { type: 'number' }, currency: { type: 'string' } },
});
await shop.createTable('main', 'orders', {
  type: 'object', additionalProperties: false, required: ['total', 'lines'],
  properties: { total: { $ref: 'project:Money' }, lines: { type: 'array', items: { $ref: 'project:Money' } } },
});
await shop.put('main', 'orders', 'o1', {
  total: { amount: 30, currency: 'EUR' },
  lines: [{ amount: 10, currency: 'EUR' }, { amount: 20, currency: 'EUR' }],
});
await shop.find(draft, 'Money', { where: { data: { path: 'amount', gte: 20 } } });
// orders/o1 ['lines', '1'] { amount: 20, … }, then orders/o1 ['total'] { amount: 30, … }
```

- The places come from each table's schema: also through another definition, in nested objects, array items (each
  item a value of its own), dictionary values and recursive entries at any depth. Not inside a union arm.
- Values read as `get` reads them. Order: table name, row id, then path segment by segment, array indexes as numbers.
- `where` is the query language with the value as `data`; it takes `data` and `id` only, no row times.
- No index serves `find`. The tables that use the definition are read whole while they hold at most `scanLimit`
  versions together; otherwise `scan_refused`, with up to 10 of those tables in `subjects`. Narrow `tables`.

## Guarantees

- A query, count, search or find reads one point in one snapshot: it never shows half of a commit or a job's switch.
- A query's rows are exactly the rows `get` shows at that point that match the filter, in the sort order, ties by id.
- A page with `after` starts strictly after the cursor row's sort values and id, as the point shows that row.
- On a big table, a query no ready index serves is refused with `scan_refused` before it reads a row; a small table
  answers every query.
- A key other than `data`, `id`, `createdAt` and `updatedAt`, a bad sort direction or a path that does not parse is
  `unsupported` before any SQL runs.
- A ready index serves every branch and revision of its table; adding one changes no result, only what is admitted.

## Limits

- Admission counts versions, not rows: a table with few rows and many edits is big.
- An engine instance remembers a table it found big; the table stays big there after a squash or purge removes versions.
- A count without `upTo` reads every row in its range: a wide range on a big table takes as long as its rows.
- Search has no ranking, prefixes, fuzzy matching or languages.
- Search counts every version of its tables, also those of an unfinished job above the Draft: while a job rewrites a
  table, a search of it can be `scan_refused` where a query is not.
- `find` reads its tables whole; a project with big tables that use the definition must name the tables.
- Text keys hold 200 characters: longer values that share them sort by id among themselves through an index.
- An index is built in the background: until it is ready, the queries it would serve on a big table are refused.
