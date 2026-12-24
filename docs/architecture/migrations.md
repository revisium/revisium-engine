# Migrations

A migration changes the schemas of a Draft and rewrites the rows to match. It comes from ops (`migrate`) or from an
edited schema document (`setSchema`, `patchSchema`, `setDefinition`, `patchDefinition`), from which the engine derives
the ops. Every migration runs as a job; a Draft holds one migration until commit or revert.

Back to [How the engine works](../ARCHITECTURE.md). How a job builds and switches the Draft: [jobs.md](jobs.md). Methods
and refusals: [API reference §6](../API.md#6-schema-changes).

## Example: a dry run, a refusal, consent

```ts
import { create, type Op } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!);
await engine.init();
await engine.createProject('shop');
const shop = await engine.project('shop');
const draft = { branch: 'main', at: 'draft' } as const;

await shop.createTable('main', 'books', {
  type: 'object', additionalProperties: false, required: ['title', 'pages'],
  properties: { title: { type: 'string' }, pages: { type: 'string' } },
});
await shop.put('main', 'books', 'dune', { title: 'Dune', pages: '412' });
await shop.put('main', 'books', 'emma', { title: 'Emma', pages: 'many' });
await shop.commit('main');
await shop.put('main', 'books', 'emma', { title: 'Emma II', pages: 'many' }); // edited in the Draft

const ops: Op[] = [
  { op: 'cast', table: 'books', path: ['pages'], to: 'number' },
  { op: 'remove', table: 'books', path: ['title'] },
];
const preview = await shop.migrate('main', ops, { dry: true });
// preview.result: { schemas: { books: … }, ops, changed: [1, 2],
//                   failing: [{ table: 'books', id: 'emma' }], loss: [0, 1] }

await shop.migrate('main', ops, { cast: 'lenient' });
// throws data_loss, subjects [{ table: 'books', id: 'emma' }]: 'Emma II' is not in Head

const saved = await shop.migrate('main', ops, { cast: 'lenient', allowLoss: true });
// saved: { job: '6', done: true, result: { …, changed: [2, 2], failing: [], loss: [0, 1] } }
await shop.list(draft, 'books');
// dune { pages: 412 }, emma { pages: 0 }
(await shop.history(draft, 'books')).items[0].log;
// [{ g: '34359738368', loss: 1, ops: [
//     { op: 'cast', id: '001f16b5', path: ['pages'], to: 'number', else: 0 },
//     { op: 'remove', id: '081f7e82', path: ['title'] } ] }]
await shop.migrate('main', [{ op: 'add', table: 'books', path: ['year'], schema: { type: 'number' } }]);
// throws migration_pending
```

- The dry run counts per op: the cast changes `dune`, the removal both rows. `emma`'s `"many"` cannot be cast, so it is
  in `failing`; only `emma`'s title counts as a loss.
- `dune`'s title is erased without consent: Head holds it. `emma`'s `pages` becomes `0` without consent too: its
  `"many"` is the Head value. Only `"Emma II"`, written in this Draft, needs `allowLoss`.
- `g` is the number of the job's generation; `x-id`s are random.

## Ops

| Op | Schema | Rows |
|---|---|---|
| `add { path, schema, default? }` | The node is placed and made required; missing parents are created. | Every row whose parent at the path is an object gets `default`, else the node's own `default`, else the empty value of its type (`''`, `0`, `false`, `[]`, an object of its required members). A row whose parent is absent or null stays as it is. |
| `remove { path }` | The node goes, and its key leaves `required`. | The value is deleted. |
| `move { path, to }` | The node moves; it stays as required as it was. | The value moves; an absent value stays absent. A null or absent parent of `to` is created. |
| `cast { path, to: 'number' \| 'string', else? }` | The type changes in place (`null` in a type list stays); a `default` becomes `0` or `''`. | `"2.5"` → `2.5`; a number → its stored text (`1.50` → `"1.50"`). `null` and absent stay. |

- A path is a list of keys; `'*'` is every item of an array or every value of a dictionary, and may repeat
  (`['variants', '*', 'price']`). An empty array stays empty.
- A cast to number accepts only a strict JSON number text: no spaces, `NaN` or `Infinity`. Any other string refuses the
  whole migration with `cast_failed`, naming up to 10 rows, unless the op has `else` or the save passes
  `cast: 'lenient'`. Then such a value becomes `else`, or the node's default when it has the new type, else `0` / `''`.
  The resolved value is stored in the log.
- An op names a `table` or a `definition`. A definition's ops are placed at every use of it, in every table, also in
  array items and other definitions; the table schemas keep their `$ref`.
- At a kind's use (`$ref`), a cast is `unsupported`, except at a `builtin:Formula`, where it changes the result type.
  Changing a field into a link or out of one converts the stored values between ids and row identities in the same
  pass; a name nothing holds stays as written and the write path refuses it.

Refused before any job starts: a `path` or a move's `to` that is not a list of names, such as `'title'` for
`['title']` (`invalid_data`); another op name or a cast to another type (`unsupported`); a path into a `$ref`, or a
`move` out of or into an array item or dictionary value (`unsupported`); a missing field or table, and a path into a
union arm (`not_found`); any op on a built-in (`unsupported`); removing a field an `x-indexes` entry names or a formula
reads (`in_use`).

## Document saves

A save sends the whole edited document (or a JSON Patch to it). The engine compares it with the Draft's schema by node
identity (`x-id`, or the same place with a compatible type) and derives ops in an order the rows can take: removals,
moves (shallower targets first), the other removals, casts, then additions. A rename needs the node's `x-id`; without
it, a renamed field is a removal and an addition. The identity rules: [table schemas](schemas.md) and
[API reference](../API.md#setschemabranch-table-document-opts--operationmigrateresult).

- Everything that is not an add, remove, move or cast (nullable, required, bounds, enum, union arms, `x-order`,
  `x-indexes`) changes the schema only. Every row is then validated against it.
- A save may follow a migration in the same Draft: it continues it, and the tables it changes join the migration's.
  `migrate` after a save is `migration_pending`.
- A save that changes nothing (a document equal to the stored one, or `migrate` with no ops) starts no job and leaves
  the Draft as it was: its operation is done at once, its report empty.
- `expect` (the version the document was read at) is checked when the save is enqueued and again when its job starts;
  a mismatch is `conflict`, before any other refusal.

## The job

Every migration and every dry run is a job of kind `migrate` (`upgrade` for built-ins). The call locks the branch row,
runs the guard table and the front (the checks above) in one transaction, and enqueues the job. It then waits for the
job's end, unless `wait: false`. The steps, at the job's generation G above the Draft (see [jobs.md](jobs.md)):

1. **Start.** Plugins `prepare` each target schema; the schemas are compiled and staged at G, and each target's
   catalog row gets the step appended to its log. The plugins' `after` hooks see the schema events.
2. **Transform.** Each table's Draft rows are copied into G through one generated jsonb statement per page of 2,000
   rows. A row the ops leave as it was keeps its version and token. Uncastable values are listed over every table,
   then refuse the job with `cast_failed`.
3. **Derive.** Every row of each table goes through the plugins (formulas recomputed, links checked) and validation, so
   a formula reads the transformed rows of other tables. A row that fails is `invalid_data`, naming up to 10 rows.
4. **Replay and switch.** Rows users wrote at the Draft meanwhile are replayed into G in the new shape, through the
   same casts and loss check. Then G becomes the Draft (a small job folds its rows into the Draft instead), and the
   Draft holds the migration.

While the job is unfinished, row writes and `createTable` go on; rows are replayed. Commit, revert, merge, renaming or
deleting a table, creating or deleting a definition, another `migrate`, `patchMany` and `removeMany` are refused with
`job_pending`. A migration job can be cancelled until the switch; after it the Draft holds the migration, and `revert`
removes it.

## Data loss and consent

A value counts as a loss when a step erases it from a row that has a version in the current Draft and the value differs
from that row's value at Head. Three things erase a value:
- a `remove`;
- a cast that replaces an uncastable value by `else` (given, or resolved by `cast: 'lenient'`);
- a stored field becoming a formula (the log marks it with a `derived` op).

The comparison is made at the op's path, after the earlier ops of the same step, against the Head row as stored; under
a `'*'` it compares the whole array or dictionary above it. A row the Draft never wrote is never a loss, and neither is
a Head value in a row edited elsewhere. So the guarantee is narrow: consent protects uncommitted values only. Values
inherited from Head are erased from the Draft without a refusal; Head and older revisions keep them.

Without `allowLoss: true` a loss refuses the job with `data_loss`, naming up to 10 rows, also for a row written while
the job ran. With it, the step's log entry records `loss`: the number of distinct rows that lost values, per table.

## Dry run

`{ dry: true }` runs the same job and deletes its rows at G at the end; nothing reaches the Draft, and the Draft stays
free for a migration. It is waited for like any job (`wait: false` returns at once; the report is then the job's
`result`). It ignores `allowLoss`, takes `cast`, and reports instead of refusing on casts, validation and loss. A dry
`migrate` is still refused while the Draft holds a migration (`migration_pending`).

The report (`MigrateResult`) is the same for a real save:

| Field | Holds |
|---|---|
| `schemas` | The new document of every table and definition it changes. |
| `ops` | The ops it runs; for a document save, the derived ones. |
| `changed[i]` | Rows op `i` changes; a schema-only op changes 0. |
| `failing` | Rows that would refuse it (`cast_failed`, `invalid_data`, a refused replay), capped ([Limits](../API.md#limits)); empty after a real save. |
| `loss[i]` | Rows op `i` erases a loss from; one more entry for the formula markers when they lose any. |

## One migration per Draft

The branch row holds the Draft's migration flag and its tables. A migration job sets them at its switch; a merge that
takes a schema from its source claims them too (`migration_pending` if held).
- A commit ends the migration. A partial commit or revert that selects anything in a migrated table must select every
  table of the migration (`incomplete_selection` names the rest); it then ends the migration too.
- A full revert drops the migration with the Draft.
- Revisions keep the schema and data they were committed with. A migration never touches them or other branches.

## The log

Each table and definition carries its migration log in its catalog row: one entry `{ g, ops, loss? }` per step. The ops
are as the rows took them: with node ids, a definition's ops placed at each use, resolved `else` values, reference
conversions (`encode`, `decode`) and `derived` markers (`{ op: 'derived', path, on, was? }`). `history` of a table
returns the steps new in each version as `log`, and `compare` as `steps`. Merge replays them on rows of
another branch ([merge.md](merge.md)); a package holds no log, so apply derives its steps from the delivered and the
target's schemas ([EXPORT.md](../EXPORT.md)). Format:
[API reference](../API.md#migration-log).

## Built-ins and `upgrade`

A project's built-ins are read-only catalog rows with a version. When the engine ships a newer version, a row write
into a table that uses the older one is `upgrade_required`. `upgrade(branch)` is one `upgrade` job that saves every
changed built-in into the Draft and adds its new fields, with their defaults, at every place that uses it. The step is
logged as `builtin:<name>@<version>` (several joined by spaces) on the built-in and every using table, so two branches
upgraded apart hold the same step and merge without conflict. Missing built-ins are added in one transaction, without
a job. Nothing left to upgrade: `{ done: true }` with no job, also on a retry of a completed upgrade under its request
id. Details: [API reference](../API.md#built-ins-and-upgradebranch--wait---operation).

## Guarantees

- A migration changes the rows of the Draft only: Head, revisions and other branches keep their schema and data.
- A migration is all or nothing: a failing cast (`cast_failed`), an invalid row (`invalid_data`) or a refused loss
  (`data_loss`) leaves the Draft as it was.
- A step that erases a value edited in this Draft and not in Head is refused with `data_loss` unless `allowLoss: true`;
  a value Head holds is never a loss.
- A dry run reports what the save would do and writes nothing: the Draft and its migration flag are unchanged.
- A save that changes nothing starts no job, logs no step and leaves the Draft's version.
- A Draft holds one migration: `migrate` while it holds one is `migration_pending`, while a migration job is unfinished
  `job_pending`.
- A row a migration leaves as it was keeps its version token.

## Limits

- Ops are add, remove, move, and cast to number or string. Everything else is a document save; a change of meaning
  under one name keeps the values.
- A path cannot reach into a union arm or a `$ref`; a move cannot leave or enter an array item or dictionary value.
- Every migration that changes something, a schema-only one included, is a job that reads every row of each target table twice (transform
  and derive).
- Consent covers values written in the current Draft only; values inherited from Head are erased without it.
- A value moved and then removed in one step counts as a loss whenever its row has a Draft version: Head holds it at
  the old path, not the new one.
- A refusal names the first rows only; a dry run lists a capped number ([Limits](../API.md#limits)).
- A save that swaps two field names is `unsupported`.
- A save the job refuses (`cast_failed`, `invalid_data`, `data_loss`) leaves its failed job in
  `jobs(branch, { finished: true })`, with the refusal as its `error`.
