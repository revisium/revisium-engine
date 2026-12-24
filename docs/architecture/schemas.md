# Table schemas

A table is one JSON Schema document, stored as a row of the catalog table and versioned like any row. Shared parts are
definitions: a project's own (`project:<name>`) and the built-ins the plugins ship (`builtin:<name>`). A field uses a
definition by `$ref`; links, references and formulas are uses of *kinds*, built-ins whose node a plugin's code makes
from the use's arguments.

Back to [How the engine works](../ARCHITECTURE.md). How catalog rows are stored: [storage.md](storage.md). Methods and
refusals: [API reference §5](../API.md#5-tables-and-definitions). What a save does to rows:
[migrations](migrations.md).

## Example: a definition, a table, a rename

```ts
import { create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!);
await engine.init();
await engine.createProject('shop');
const shop = await engine.project('shop');
const draft = { branch: 'main', at: 'draft' } as const;

await shop.createDefinition('main', 'Money', {
  type: 'object', additionalProperties: false, required: ['amount', 'currency'],
  'x-params': { properties: { currency: { 'x-slot': true } } },
  properties: { amount: { type: 'number' }, currency: { type: 'string', 'x-param': 'currency' } },
});
await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['title', 'price'],
  properties: {
    title: { type: 'string' },
    price: { $ref: 'project:Money', 'x-with': { currency: { type: 'string', enum: ['EUR'] } } },
  },
});
await shop.put('main', 'products', 'lamp', { title: 'Lamp', price: { amount: 20, currency: 'EUR' } });
await shop.put('main', 'products', 'desk', { title: 'Desk', price: { amount: 9, currency: 'USD' } })
  .catch((e) => e.code); // 'invalid_data', subjects [{ table: 'products', id: 'desk' }]

const read = await shop.schema(draft, 'products');
// read.schema: the document as written, plus ids and order (ids are random):
// { type: 'object', 'x-id': '0450efbc', 'x-order': ['title', 'price'], …, properties: {
//   title: { type: 'string', 'x-id': 'c2b2b3d6' }, price: { $ref: 'project:Money', 'x-id': '3d56860c', … } } }

const doc = structuredClone(read.schema) as any; // the read-back document, `title` renamed to `name`
doc.properties.name = doc.properties.title;
delete doc.properties.title;
doc.required = ['name', 'price'];
await shop.setSchema('main', 'products', doc, { dry: true });
// result.ops: [{ op: 'move', path: ['title'], to: ['name'], … }]: the id went with the node

await shop.setSchema('main', 'products', {
  type: 'object', additionalProperties: false, required: ['name', 'price'],
  properties: {
    name: { type: 'string' },
    price: { $ref: 'project:Money', 'x-with': { currency: { type: 'string', enum: ['EUR'] } } },
  },
}, { dry: true });
// result.ops: [{ op: 'remove', path: ['title'], … }, { op: 'add', path: ['name'], default: '', … }]:
// written without ids, `price` keeps its id by place and `name` is a new field
```

## The document

- The catalog row holds the document as written, plus an `x-id` on every node and an `x-order` on every object (its
  member names in order: jsonb keeps no key order). `schema(at, table)` returns it, and a save takes it back as it is.
- The engine applies the keywords as written. It adds no `required` and no `additionalProperties: false`: an object
  written without them accepts absent members and other members.
- Rows are validated by Ajv in strict mode against the resolved document (below), with system fields left out.

**Accepted.** Types, also with `null` (`{ "type": ["string", "null"] }`); optional members (left out of `required`:
absent differs from null); unions `oneOf`, by kind or by a `const` tag; dictionaries `{ "type": "object",
"additionalProperties": <schema> }`; `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`,
`maxLength`, `pattern`, `enum`, `minItems`, `maxItems`, `const`, `default`, `title`, `description`; local `$defs`;
`$ref`; and the engine's keywords `x-id`, `x-order`, `x-with`, `x-param`, `x-params`, and `x-indexes` on a table's root
([queries](queries.md)).

**Refused at save.**
- A table whose resolved root is not `type: 'object'` (a row is an object), at creation and at every save of the table
  or of a definition that is its root: `invalid_data`.
- A keyword Ajv does not know in strict mode, or a `format` (none is registered): `invalid_data`.
- Any other `x-` keyword, plugin keywords included (`"x-link": "authors"`): `invalid_data`. Links, references and
  formulas are written only as uses of their kinds.
- Beside `$ref`, anything but `x-with`, `title`, `description`, `x-id`, `x-order`: `invalid_data`.
- An `x-id` the Draft's document of that table or definition does not hold (in `createTable`: any `x-id`), or one id
  on two nodes: `invalid_data`.
- A `$ref` that names nothing: `dangling_ref`. A `$defs` name holding `?` or starting with `builtin:` or `project:`:
  `invalid_data`.
- `x-indexes` below a table's root or in a definition: `unsupported`. A table name starting with `project:`,
  `builtin:` or `set:`: `unsupported`.

The engine walks `properties`, `items`, `additionalProperties`, `oneOf` and `$defs`. Ajv also applies `anyOf`, `allOf`
and `not`, but the engine does not look inside them: a `project:` or `builtin:` ref there does not resolve
(`invalid_data`).

## `$ref` and `x-with`

- **Scopes.** Local `#/$defs/<name>` (in the document the ref is in), project `project:<name>`, built-in
  `builtin:<name>`. One resolver serves validation, the plugins, migrations and the bundle.
- **A `$ref` replaces its node.** The type, the default and the meaning come from the target and the arguments.
- **Parameters.** A definition declares them in `x-params`, an object schema of `properties` and `required`. A slot
  (`"x-slot": true`) takes a scalar schema (`type`, `const`, `default`, constraints) that replaces the node marked
  `"x-param": "<name>"`; a slot left out keeps the definition's own node. Any other parameter takes a plain value.
  An argument not declared, a required one missing, or one that does not fit: `invalid_data`.
- A project definition declares slots only (a value parameter: `unsupported`). Every `x-param` must be declared and
  every declared slot used (`invalid_data`).
- Two uses with different arguments are two bindings: they validate differently and keep their own field identity.

**Kinds** are built-ins made by code. Their parameters are in [links](links.md) and [formulas](formulas.md):

| Kind | Plugin | Stands for |
|---|---|---|
| `builtin:Link`, `builtin:LinkPair` | `links` | a row's id; `{ table, row }` |
| `builtin:TableRef`, `builtin:FieldRef` | `tableRefs`, `fieldRefs` | a table's name; a field's path |
| `builtin:Formula` | `formulas` | a computed scalar |

A member of a kind's node gets the id `<the use's x-id>.<member>` (a pair's `table` and `row`).

## Node identity and order

- Ids are issued by the engine at creation and kept by every save. A project seed and an imported package keep theirs.
- A save compares the Draft's document with the new one by `x-id`. A node without one is the Draft's node at the same
  place (the same member name or step under the same parent node) when that node's id is not given to another node
  and the kinds are compatible: the same type, string and number or integer, the same `$ref`, or a kind's use compared
  by the node it stands for. Otherwise it is new.
- So a document written anew, without ids, keeps every value. A rename needs the id: the read-back document, a patch
  `move` or a `move` op. The ops a save derives and what they do to rows: [migrations](migrations.md).
- `x-order` keeps the members it lists that still exist, then the others as written. A renamed member keeps its place
  in `x-order` and in `required`.

## Definitions and built-ins

- **Project definitions** are catalog rows `project:<name>`, versioned like tables: a Draft change, committed or
  reverted; a revision and a fork keep the definition they had. Tables and other definitions use them.
  `deleteDefinition` is `in_use` while a table or definition uses it.
- **Built-ins** are documents a plugin ships: `builtin:File` and the system fields `builtin:createdAt`, `updatedAt`,
  `id`, `version`. A new project gets them as its first revision. They are read-only: a save or an op on one is
  `unsupported`.
- **Versions.** Each built-in carries `"x-definition": { "version": n }`. A revision and a fork keep the version they
  were written with. When the engine's plugin ships a newer one, a row write into a table that uses the older version
  is `upgrade_required` until `upgrade(branch)` ([migrations](migrations.md)).
- **Kinds** are not catalog rows: they are not seeded, exported or upgraded, and their version is in the code.
  `definition(at, 'builtin:Link')` and `definitions(at)` show each read-only with its parameters.
- **Recursion.** A local entry of a table's own `$defs` may use itself (a tree). A definition holding a recursive local
  ref is `unsupported`; definitions that use each other in a cycle are `invalid_data`.
- **Document versions.** A table's or definition's `version` is a hash of its identity and document. A rename, a
  commit, a fork and a step logged on it by a definition's save keep it. A save, rename or delete given `expect` is
  `conflict` when it differs.

## Where plugin fields may not sit

A link, a reference, a formula, a file or a system field inside a union arm, a dictionary value or a recursive local
entry is `unsupported` at schema save, also when it is reached through a definition used there. The message names the
kind and the place. No plugin handles values at those places.

## The schema tree

Every read and write of a table uses its tree: the document with every `$ref` resolved (definitions inlined with their
arguments bound, kinds expanded into their nodes), the list of its nodes with their data paths, and the validator.

- **Cache key.** The table's document version; when the document uses catalog definitions (project ones or stored
  built-ins), also the versions of every definition at that point. A definition's save gives every table that uses
  one a new tree. A table that uses only kinds reads no definitions.
- An engine keeps a bounded number of trees and validators (one per resolved document; [Limits](../API.md#limits)); past that, the oldest of each
  goes, and a later read of its schema builds it again. A transaction reads the catalog of its point once, until it
  writes a catalog row.
- **Bundle.** `schema(at, table, { bundle: true })` returns the document plus every definition it reaches, in
  `$defs` by `$id`; a use with arguments points at an entry of its own binding (`project:Money?aa7f0230`). A plain
  validator (Ajv `strict: false`) given only the bundle checks a row's shape as the engine does at that point; it does
  not check what lies outside the row, such as a link to a missing row (`dangling_ref`).

## Guarantees

1. Writes check every keyword: a row that does not match its table's resolved schema is refused `invalid_data`,
   naming the row, and nothing is written.
2. Every node of a stored document has an `x-id`, unique in the document, and every object an `x-order`.
3. A read fed back derives nothing: a document saved as `schema()` returned it starts no job, changes no row and logs
   no step.
4. A save keeps the values of every node whose id it keeps or that it matches by place (a node without an id takes the
   id of the Draft's node at its place); a rename without ids is a removal plus an addition.
5. A `$ref` replaces its node: no stored document holds a sibling of `$ref` other than `x-with`, `title`,
   `description`, `x-id`, `x-order`, nor a plugin keyword outside a built-in.
6. Built-ins are read-only, and every point reads a built-in at the version it was written with.

## Limits

- `anyOf`, `allOf` and `not` are not walked: a `project:` or `builtin:` ref inside one is `invalid_data`, so no
  definitions, links or formulas there.
- Objects are applied as written: one without `additionalProperties: false` accepts extra members.
- Arguments are scalar schemas or plain values; a project definition takes slots only.
- Recursion only in a table's own `$defs`, with no plugin field inside it.
- No `format` keyword. A `$defs` name may not hold `?` (the bundle names bindings so).
