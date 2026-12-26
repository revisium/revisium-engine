# Revisium engine — guide: schemas

Tasks with short code. Every call matches the public types (`src/engine/foundation/types/types.ts`); the full rules of each
method are in [API.md](API.md). Start with [OVERVIEW.md](OVERVIEW.md) for the model.

Guide pages: [Start, rows, queries](GUIDE.md) · [Schemas](GUIDE-schemas.md) · [Versions](GUIDE-versions.md).

On this page: [Schemas](#schemas) · [Schema changes](#schema-changes) ·
[Links, formulas, files, system fields](#links-formulas-files-system-fields)

## Schemas

A table schema is one JSON Schema document. Write it with the builder or by hand; both give the same document. The
engine's methods take the builder's objects as they are: a table as `{ schema }`, a definition as `{ name, schema }`.
The builder is `s`; its objects have the types `SchemaTable`, `SchemaField`, `SchemaDef`, `SchemaUse` and (in `s.edit`)
`SchemaEditor`, and `s.Infer<typeof t>` is the row type of a table, field or definition.

```ts
const money = s.def('Money', { amount: s.number().min(0), currency: s.string().default('EUR').param('currency') });
const address = s.def('Address', { street: s.string(), city: s.string() });

const products = s.table({
  title: s.string().min(1).index(),                       // an x-indexes entry
  qty: s.integer().default(0),
  price: money.with({ currency: s.enum(['EUR']) }),       // a shared definition with an argument (x-with)
  total: s.number().formula('price.amount * qty'),        // computed, read-only in the row type
  category: s.link('categories', { nullable: true, onRemove: 'clear' }),   // builtin:Link
  tags: s.array(s.string()),
  note: s.string().optional(),                            // may be absent from a row
  cover: s.file(),                                        // builtin:File
  created: s.sys.createdAt(),                             // shown on read, never stored
}).search();                                              // full-text index for search()

const customers = s.table({
  home: address,                                          // { "$ref": "project:Address" }: the shared shape, not a copy
  past: s.array(address),                                 // items: { "$ref": "project:Address" }
  work: address.optional(),
});

type Product = s.Infer<typeof products>;
type Customer = s.Infer<typeof customers>;                // home: { street: string; city: string }, ...

await shop.createTable('main', 'categories', s.table({ name: s.string() }));
await shop.createDefinition('main', money);
await shop.createDefinition('main', address);
await shop.createTable('main', 'products', products);
await shop.createTable('main', 'customers', customers);
```

A definition used as a field, as array items or with `.optional()` is its `$ref`: every table that uses it follows
when the definition changes. A definition kept inside one table's document is local: `s.table({...}).defs(line)` and
`s.local(line)`.

Links, references and formulas are **kinds**: built-ins written as `{ "$ref": "builtin:<Kind>", "x-with": { …arguments } }`.
A `$ref` replaces its node: beside it only `x-with`, `title` and `description`. There are no short forms such as
`"x-link": "categories"` on a string field; the engine refuses them. The builder calls:

```ts
s.link('authors')                                          // builtin:Link, a row's id
s.link('authors', { nullable: true, onRemove: 'clear', default: null })
s.link(['people', 'firms'])                                // builtin:LinkPair (a list is always a pair): { table, row }
s.tableRef({ default: 'products' })                        // builtin:TableRef, a table's name
s.fieldRef('source', { onRemove: 'clear', nullable: true }) // builtin:FieldRef, a field of the table `source` names
s.number().nullable().default(0).formula('price * qty')    // builtin:Formula, the chain before .formula() is its result
s.file()                                                   // builtin:File
money.with({ currency: s.enum(['EUR']) })                  // project:Money with an argument
s.string().param('currency')                               // a slot of a definition; s.def declares it in x-params
f.title('…').description('…').optional().index()           // what a ref field still chains
```

`.default()`, `.min()`, `.nullable()` and other constraints do not exist after `.formula()` or on a link (a type
error): the kind's arguments say it all.

The same `products` as a document (abridged):

```ts
await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false,
  required: ['title', 'qty', 'price', 'total', 'category', 'cover'],
  properties: {
    title: { type: 'string', minLength: 1 },
    qty: { type: 'integer', default: 0 },
    price: { $ref: 'project:Money', 'x-with': { currency: { type: 'string', enum: ['EUR'] } } },
    total: { $ref: 'builtin:Formula', 'x-with': { result: { type: 'number' }, expression: 'price.amount * qty' } },
    category: { $ref: 'builtin:Link', 'x-with': { to: 'categories', nullable: true, onRemove: 'clear' } },
    cover: { $ref: 'builtin:File' },
  },
  'x-indexes': [{ fields: [['title']] }],
});
```

`money` declares its slot: `s.def` writes `"x-params": { "properties": { "currency": { "x-slot": true } } }` beside the
node marked `"x-param": "currency"`. A use may leave the slot out (the definition's own node applies) unless the
definition lists it in `required`.

Dialect: objects are accepted as written; the builder writes them in Revisium style, every member required and
`additionalProperties: false` (an object without it accepts extra members). Nullable is
`{ "type": ["string", "null"] }`; unions are `oneOf`; dictionaries are `additionalProperties: <schema>`; the usual
constraints (`minimum`, `maxLength`, `pattern`, `enum`, `minItems`, ...) apply. Reading back:

```ts
await shop.tables(draft);                                    // ['categories', 'products']
await shop.schema(draft, 'products');            // { name, schema, version }: schema as stored, "x-id" and "x-order" added
await shop.schema(draft, 'products', { bundle: true });      // schema plus every definition it reaches: for a plain validator
await shop.definition(draft, 'Money');                       // { name: 'Money', schema, version }
await shop.definitions(draft);                               // [{ name: 'builtin:File', ... }, { name: 'Money', ... }, ...]
await shop.renameTable('main', 'categories', 'sections');
await shop.deleteTable('main', 'sections');                  // in_use while a schema links to it
```

A read is what its save takes, with the document's `version`: give it back as `expect` to a save, `renameTable`,
`deleteTable` or `deleteDefinition`, and the call is refused (`conflict`) when someone changed the document since your
read, instead of silently undoing their change. A change of a definition a table uses leaves the table's version.

## Schema changes

Edit the document; the engine compares it with the Draft's document by node identity (`x-id`) and derives the
migration: a renamed key moves the values, a new node gets its default in every row, a string ↔ number type change
casts, everything else only validates. A node written without `x-id` is the stored node at the same place when the kinds
are compatible. So an unchanged schema written again from code, without ids, keeps its values; to rename a field and
keep its values, start from the stored document or use a `move`. A
link or formula is compared by the node it stands for: a plain `author: s.string()` rewritten as `s.link('authors')`
stays the same field and its values become links.

```ts
const products = await shop.schema(draft, 'products');
await shop.setSchema('main', 'products', s.edit(products, (t) => t   // s.edit: pure, carries products.version as expect
  .move('title', 'name')
  .add('sku', s.string().default(''))
  .remove('tags')
  .change('qty', (f) => f.max(100))));

// the same without the builder
const { schema, version } = await shop.schema(draft, 'products');
const doc = schema as any;
doc.properties.name = doc.properties.title; delete doc.properties.title;   // keeps the node's x-id: a rename
doc.required = doc.required.map((k: string) => (k === 'title' ? 'name' : k));
await shop.setSchema('main', 'products', doc, { expect: version });

await shop.patchSchema('main', 'products', [{ op: 'replace', path: '/properties/qty/maximum', value: 200 }]);
```

A definition changes the same way: its whole document (or a JSON Patch to it), saved by its bare name; every table and
place that uses it follows (array items and other definitions too), in the same migration.

```ts
const address = await shop.definition(draft, 'Address');              // as stored, with the engine's x-ids
const next = s.edit(address, (d) => d
  .move('street', 'line')                                              // street → line moves the values
  .add('country', s.string().default('NL')));                          // country: 'NL' in every use
await shop.setDefinition('main', next, { dry: true });                  // result: the derived ops and the rows they change
await shop.setDefinition('main', next);                                 // or setDefinition('main', 'Address', document)
await shop.patchDefinition('main', 'Address', [{ op: 'replace', path: '/properties/country/default', value: 'BE' }]);
```

A definition written anew (`s.def(...)`) has no ids: each node is the stored node at its place, so values are kept at
every use; a renamed member written that way is a removal plus a new member (its values lost). Rename through the stored
document, `s.edit`, or a `move` op. A field that keeps its name but changes its meaning keeps its values too: remove it in
one save and add it in a later one.

Explicit ops, also inside every array item (`'*'`):

```ts
await shop.migrate('main', [
  { table: 'products', op: 'add', path: ['stock'], schema: { type: 'integer' }, default: 0 },
  { table: 'products', op: 'move', path: ['qty'], to: ['reserved'] },
  { table: 'products', op: 'cast', path: ['sku'], to: 'number', else: 0 },        // else: a value that cannot convert
  { definition: 'Money', op: 'add', path: ['note'], schema: { type: 'string' }, default: '' },
]);
```

Before saving, see the effect without writing anything (`dry: true` on any save):

```ts
const { result } = await shop.migrate('main', ops, { dry: true });   // { schemas, ops, changed, failing, loss? }
await shop.migrate('main', ops);                                       // the same report, now applied
await shop.setSchema('main', 'products', doc, { cast: 'lenient', dry: true });
```

Options of a save: `cast: 'lenient'` (a value a cast cannot convert becomes the node's default instead of refusing
with `cast_failed`), `allowLoss: true` (consent to erase values written in this Draft and not committed yet; else
`data_loss`), `wait: false` (return `{ job, done: false }` at once), `dry: true` (keep nothing; a dry run reports
losses instead of needing consent, and waits unless `wait: false`). A Draft holds one migration until commit
or revert; later document saves continue it.

## Links, formulas, files, system fields

**Links** hold a row's identity; clients read and write ids.

```ts
// schema: category: { $ref: 'builtin:Link', 'x-with': { to: 'categories' } }   (s.link('categories'))
await shop.rename('main', 'categories', 'phones', 'smartphones');   // every referrer now reads 'smartphones'
await shop.backlinks(draft, 'categories', 'smartphones');           // { items: [{ table, id, path: ['category'] }], next? }
await shop.backlinkCounts(draft, 'categories', 'smartphones', { upTo: 999 });   // [{ table, path, rows }], rows ≤ 1,000
await shop.linksFrom(draft, 'products', 'p1');                      // [{ path: ['tags', '0'], table, id }]
await shop.references(draft, 'products', { field: ['price', 'amount'] });   // rows holding that table/field reference
```

Removal policies (`onRemove`): `restrict` (default: refuse, `in_use`), `clear` (set to null; needs `nullable: true`),
`remove-item` (drop the nearest array item holding it; only inside an array). A pair `{ table, row }` links to one of
several tables: `{ $ref: 'builtin:LinkPair', 'x-with': { to: ['products', 'services'] } }` (`s.link(['products',
'services'])`). `renameTable` rewrites `to` wherever it is written, tables and definitions alike.

**Formulas** are computed on every write and stored; a sent value is ignored.

```ts
// lines[].amount: s.number().formula('qty * price'); total: s.number().formula('sum(lines[*].amount)')
// as written: { $ref: 'builtin:Formula', 'x-with': { result: { type: 'number' }, expression: 'sum(lines[*].amount)' } }
// across rows: unit = product.price (through a link); orderCount = count(@referrers(orders.customer)[*]) (backwards)
const r = await shop.get(draft, 'orders', 'o1');
r!.note;   // { 'x-formula': { errors: [{ path: ['total'], reason: 'division-by-zero' }] } } when a formula failed
```

A failed formula never refuses the write: the field holds its fallback (`result.default`, else null or the empty
value) and the row's `note` says why. A new `expression` recomputes every row; a new `result.type` casts the stored
values; a field made a formula recomputes (`allowLoss` for values not committed yet), made plain again it keeps its last
values.

**Files** (demo plugin): the row holds the descriptor, the host stores the bytes.

```ts
await shop.put('main', 'products', 'p1', { /* ... */ cover: { fileId: 'f-123' } });   // status 'pending'
await shop.upload('main', 'products', 'p1', 'f-123',
  { size: 48211, mimeType: 'image/png', hash: 'sha256:ab12', fileName: 'cover.png', width: 640, height: 480 });
await shop.commit('main');                // refused with upload_pending while any published file is pending
```

**System fields** (`builtin:createdAt`, `updatedAt`, `id`, `version`) are shown on read from the row's facts, never
stored; a sent value is dropped. They can be filtered and sorted (except `version`).

**Built-in upgrades.** When the engine runs a newer plugin release, writes to tables that use an older built-in are
refused with `upgrade_required` until `await shop.upgrade('main')` (one migration of every built-in that changed;
commit it; no `job` when nothing changed).
