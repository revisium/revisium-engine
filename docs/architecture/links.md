# Links and references

A link is a field that names a row of another table; a table reference names a table, a field reference a field. The
client writes and reads ids and names; the store holds the identity of what they name, so a rename writes one version
and no referrer. Every write, removal and schema save keeps the rule that no reference names something missing.

Back to [How the engine works](../ARCHITECTURE.md). Kinds and `$ref`: [schemas.md](schemas.md). Methods and refusals:
[API reference §11](../API.md#11-links-and-references).

## Example

```ts
import { create, links } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!, [links]);
await engine.init();
await engine.createProject('shop');
const shop = await engine.project('shop');
const draft = { branch: 'main', at: 'draft' } as const;
const code = (e: { code: string }) => e.code;
const named = { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } };

await shop.createTable('main', 'authors', named);
await shop.createTable('main', 'tags', named);
await shop.createTable('main', 'books', {
  type: 'object', additionalProperties: false, required: ['author', 'editor', 'tags'],
  properties: {
    author: { $ref: 'builtin:Link', 'x-with': { to: 'authors' } },
    editor: { $ref: 'builtin:Link', 'x-with': { to: 'authors', nullable: true, onRemove: 'clear' } },
    tags: { type: 'array', items: { $ref: 'builtin:Link', 'x-with': { to: 'tags', onRemove: 'remove-item' } } },
  },
});
await shop.putMany('main', 'authors', [{ id: 'ann', data: { name: 'Ann' } }, { id: 'bob', data: { name: 'Bob' } }]);
await shop.putMany('main', 'tags', [{ id: 'sf', data: { name: 'SF' } }, { id: 'old', data: { name: 'Old' } }]);
await shop.put('main', 'books', 'b1', { author: 'zed', editor: null, tags: [] }).catch(code); // 'dangling_ref'
const read = await shop.put('main', 'books', 'dune', { author: 'ann', editor: 'bob', tags: ['sf', 'old'] });
const head = await shop.commit('main');

await shop.rename('main', 'authors', 'ann', 'anne'); // diff: one change, the author; no book is written
await shop.get(draft, 'books', 'dune'); // data.author 'anne'; its version differs from read.version
await shop.get({ rev: head.rev }, 'books', 'dune'); // data.author 'ann'
await shop.put('main', 'books', 'dune', { author: 'anne', editor: 'bob', tags: ['sf'] }, { expect: read.version })
  .catch(code); // 'conflict': an id the read showed now names another row
await shop.backlinks(draft, 'authors', 'anne'); // { items: [{ table: 'books', id: 'dune', path: ['author'] }] }

await shop.remove('main', 'authors', 'anne').catch(code); // 'in_use', subjects [{ table: 'books', id: 'dune' }]
await shop.remove('main', 'authors', 'bob'); // clear: dune.editor = null
await shop.remove('main', 'tags', 'old'); // remove-item: dune.tags = ['sf']
await shop.deleteTable('main', 'tags').catch(code); // 'in_use': books links to it
await shop.renameTable('main', 'authors', 'writers'); // the books document now holds { to: 'writers' }
```

## The kinds

| Kind (plugin) | Own parameters | The value | Stored as |
|---|---|---|---|
| `builtin:Link` (`links`) | `to`: a table, required | a row's id | the row's uid |
| `builtin:LinkPair` (`links`) | `to`: one or more tables, required | `{ table, row }` | the table's uid and the row's uid |
| `builtin:TableRef` (`tableRefs`) | none | a table's name | the table's catalog uid |
| `builtin:FieldRef` (`fieldRefs`) | `of`: the row's top-level table reference, required | a field's path (`billing.city`) | the field's address |

Every kind also takes `nullable` (default `false`), `onRemove` (`restrict`, `clear` or `remove-item`, default
`restrict`) and `default`. A pair is a pair whatever the number of its tables. A field's address is the table's uid,
for each `$ref` passed its use's `x-id` and the definition's uid, then the field's `x-id`: two uses of one definition
(`billing.city`, `shipping.city`) are two fields, and a rename or move keeps the address.

## Stored identity, shown ids

- **Write.** Each id or name in a reference field is resolved against the call's own rows first (a batch may link its
  rows in any order), then the Draft. A name nothing holds, or a pair whose table is not in `to`, is `dangling_ref`,
  naming `{ table, id }` (a field: `{ table, path }`). A bare id always means the row holding it now.
- **Read.** Every read shows the id each stored identity has at the reader's point: the Draft the current id, an old
  revision the id of that time.
- **Version.** A row's version also covers the ids its references show. A checked write whose read showed an id that
  now names another row is `conflict`, though the stored row did not change.

## Renames

- A row rename writes one version of that row. Formulas that read only the linked row's data are not recomputed; those
  that observe ids are ([formulas](formulas.md)).
- `renameTable` rewrites `to` of every `builtin:Link` and `builtin:LinkPair` use in every table and definition
  document at the point, used by a table or not. A table reference shows the new name; no row is written.
- A field rename or move, also inside a definition, writes no row: field references show the new path. A move of the
  top-level field that `of` names rewrites `of` in the same step.

## Removals

The policy is chosen per use; it runs on the final set of removed rows, after every row of the call is removed:

- `restrict` refuses: `in_use`, naming the referrers.
- `clear` sets the reference to null. Only with `nullable: true`, else `unsupported` at schema save.
- `remove-item` removes the array item holding it: the use must be an array's items or lie inside them (at `tags[]`
  the tag goes, at `lines[].details.author` the `lines` item). Elsewhere: `unsupported` at schema save.

Repaired rows are written in the same call through the write path and validated whole: a repair that breaks a row,
such as falling below `minItems`, refuses the removal naming that row; formulas follow. More referring rows to
repair than [Limits](../API.md#limits) allows is `too_large`, naming their count; a row that holds several references
counts once. The removals of one write (a `batch`, an inline `removeMany`) are counted together: `refs` stages each
row removal in `before` and checks them all at the first removal verified, `restrict` across all of them before any
count, and the count across all of them before any repair. A `removeMany` job is one removal too: after its rows are
removed, one statement over all of them reads the `restrict` referrers to name and the rows to repair; `in_use` first,
then `too_large`, each naming the first removed row by id, as the call does; else each referring row is written once,
against all of them: each table's rows read again by uid just before its write, the removed rows they hold asked
1,000 values at a time (a replay's: its own removed uids). The job keeps the uids storage wrote in its plan, with the
mark that its removals are decided, then verifies them page by page without `refs` checking them again; a plan this
build did not save fails the job (`invalid_state`), its generation discarded. The job holds the rows it repairs as a
removal in the call does, so its memory bound is the call's. The rows a replay removes are checked the same way after
each replay, probed by their own uids, the rows repaired before (by uid) counted with them; writes made at the Draft
meanwhile are judged when replayed ([jobs](jobs.md#limits)). A row removal's `in_use` reads the referrers of its first
501 linked rows; a table or field removal's, of every one. Rows removed together (a `batch`,
`removeMany`) may link each other.

Deleting a table that any schema links to is `in_use`, naming the linking tables, even with no rows. Its table
references, and the field references of its fields, get their policy. A save or migration that removes a field
applies the policy of the field references that name it (for a definition's field: in every using table).

## Integrity checks and when they run

| When | Check | Refusal |
|---|---|---|
| schema save | every `to` names a table; the policy fits its place; `of` names a top-level table reference of the same table; a non-null `default` names a row (`""` counts as none) | `dangling_ref`, `unsupported` |
| row write | every target exists at the Draft, after the write | `dangling_ref` |
| removal of a row, table or field | referrers by policy | `in_use`, `too_large` |
| migration | a field that becomes a link has its ids resolved; a new `to` keeps the stored identities | `dangling_ref` |
| partial commit or revert | the result names nothing missing, and nothing names a row that left | `incomplete_selection` |
| merge | a merged row links a row the target does not hold | `dangling_ref`; with a selection, `incomplete_selection` |

A write that names a row takes that row's key lock, shared; a removal takes it exclusively, and a removal with
repairs first locks the whole branch's keys ([writes](writes.md#locks-and-concurrent-writers)). The check runs after
the write, so a link and a removal racing on one row never both commit.

## Backlinks and counts

Every reference field has a value index on its stored identity: ordered for a scalar field, a set index for one in an
array. The reads of the links plugin use it, at any point:

- `backlinks(at, table, id)`: the referrers, ordered by table, id and path, paged. A pair's path ends with `'row'`.
- `backlinkCounts(at, table, id, { upTo })`: referring rows per field; a row holding the target twice counts once.
  With `upTo`, each count stops at `upTo + 1`.
- `linksFrom(at, table, id)`: every reference the row holds, with its concrete path (`['tags', '2']`).
- `references(at, table, { field })`: rows holding a table reference to the table, or a field reference to one field.

## Pairs

A pair is one unit. A patch below it is `unsupported` (set it whole); merges and selections take it whole. A field
becoming or stopping being a pair, or a field reference, is `unsupported` in a migration.

## Guarantees

1. No reference to nothing: at every Draft and Head, each reference a row holds names a row, a table or a field that
   exists at that point.
2. A link follows its row through renames and old revisions: a rename writes one version, and each point shows the id
   the row had there; its old id put again is another row.
3. Clear and remove-item repair every referrer in the call that removes the target; restrict refuses, naming them.
4. A checked write is `conflict` when an id it read now names another row.
5. A table that any schema links to is never deleted.

## Limits

- No reference inside a union arm, a dictionary value or a recursive entry ([schemas](schemas.md)).
- A capped number of referrers repaired per write ([Limits](../API.md#limits)); a larger removal must clear them first.
- A query on a table or field reference is `unsupported`; filters and sorts on links: [queries](queries.md).
- Every read of a row with references looks up the shown ids: a page with links costs one more lookup.
- Scalar and pair, or plain and field reference, do not convert into each other.
