# Formulas

A formula field holds a value the engine computes from an expression and stores like any value, so Draft, Head and old
revisions read what was stored. The expression language is the library `@revisium/formula`; the engine gives it the
types of the tables, the rows a formula reads through links, and keeps every dependent row up to date after a write.

Back to [How the engine works](../ARCHITECTURE.md). The kind and `$ref`: [schemas.md](schemas.md). Methods and
refusals: [API reference §12](../API.md#12-formulas).

## Example

```ts
import { create, links, formulas } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!, [links, formulas]);
await engine.init();
await engine.createProject('shop');
const shop = await engine.project('shop');
const formula = (type: string | string[], expression: string) =>
  ({ $ref: 'builtin:Formula', 'x-with': { result: { type }, expression } });

await shop.createTable('main', 'customers', {
  type: 'object', additionalProperties: false, required: ['rate'], properties: { rate: { type: 'number' } },
});
await shop.createTable('main', 'orders', {
  type: 'object', additionalProperties: false, required: ['customer', 'price', 'qty', 'amount', 'unit'],
  properties: {
    customer: { $ref: 'builtin:Link', 'x-with': { to: 'customers' } },
    price: { type: 'number' }, qty: { type: 'integer' },
    amount: formula('number', 'price * qty * (1 - customer.rate)'), // reads the linked row
    unit: formula(['number', 'null'], 'amount / qty'),
  },
});
await shop.patchSchema('main', 'customers', [
  { op: 'add', path: '/properties/total', value: formula('number', 'sum(@referrers(orders.customer)[*].amount)') },
  { op: 'add', path: '/required/-', value: 'total' },
]);
await shop.put('main', 'customers', 'ann', { rate: 0.1, total: 0 });
await shop.put('main', 'orders', 'o1', { customer: 'ann', price: 10, qty: 2, amount: 999, unit: 0 });
// o1.data: { amount: 18, unit: 9, … } (values sent for formula fields are ignored); ann.data.total = 18
await shop.put('main', 'customers', 'ann', { rate: 0.5, total: 0 });
// recomputed in the same call: o1.data.amount = 10, unit = 5; ann.data.total = 10
await shop.put('main', 'orders', 'o2', { customer: 'ann', price: 10, qty: 0, amount: 0, unit: 0 });
// the write succeeds: o2.data.unit = null (its fallback), and
// o2.note = { 'x-formula': { errors: [{ path: ['unit'], reason: 'division-by-zero' }] } }
```

## The language

A field is a use of `builtin:Formula` with two arguments: `expression`, and `result`, the schema of the value (`type`
one of `string`, `number`, `integer`, `boolean`, alone or with `null`, and an optional `default`). The language is the
one of `@revisium/formula` 1.0: its [README](https://github.com/revisium/formula/blob/v1.0.0-alpha.1/README.md) and
[language reference](https://github.com/revisium/formula/blob/v1.0.0-alpha.1/docs/language.md). The library parses,
types, orders and computes the formulas of a row and renames what they read. The engine adds what only it knows:

- **Types** come from the table's resolved schema; a formula inside a definition reads inside the definition.
- **A link** reads as the row it holds: `customer.rate`, further hops `category.group.rate`, also from array items. A
  null link, or a row not there, reads null. The link value itself is no value; the linked row's id is read through a
  `builtin:id` system field of its table. A pair cannot be read.
- **`@referrers(<table>.<link>)`** are the rows of `<table>` whose top-level link `<link>` holds this row, in creation
  order (by `createdAt`; rows created by one call come in a fixed order): `[0]` is the first created, `[-1]` the last.
  Sorted by a field (`@referrers(<table>.<link>, <field>)`), by the value the formula reads there (a `builtin:id`
  field holds the row's id; a failed formula field has no value; texts by Unicode code point, as the language compares
  them): rows without a value come first and equal ones stay in creation order, so `[-1]` is the last real value. Capped per row ([Limits](../API.md#limits)): over that, the read fails (`limit`), never a partial value. No hop from a
  referrer.
- The library's own limits apply; a failed read is a reason like any other (below).

## When a value is computed

- In the plugins' `prepare` step of every write of the row through the write path ([writes](writes.md)): `put`,
  `putMany`, `patch`, `batch`, `copy`, a removal's repair, a merge, a migration's pass over its tables, a recompute.
  A value sent for a formula field is ignored. A batch computes on the whole batch, so its rows may read each other.
- The value and the row's note are stored in the row's version. Reads never compute; an old revision shows the value
  it stored.
- A row whose recomputed data and note equal what it holds is not written again.

## Dependency edges

The plugin declares a read edge for each read that leaves the row: the hops it follows through links, or the backlink
it aggregates. After a row is written, renamed or removed, the base finds its dependants through those edges, walking
the value indexes of the link fields back to the reading rows:

| Read | Dependants of a change of row `r` |
|---|---|
| through a link, `customer.rate` | rows whose link holds `r` (each hop walked back) |
| a backlink, `@referrers(orders.customer)` | the rows `r` links to, before and after the write, so a relinked order updates both customers |
| the id of a linked row, or any backlink | also on a rename of `r` |

Dependants are found by row, not by field: any change of `r` recomputes the rows that read it, and only changed values
are written. Each recompute is a write of its own rows, so the dependants of dependants follow in the same call. A
rename recomputes only the reads that observe ids.

## Inline or a job

- Dependants in one table up to the in-call limit ([Limits](../API.md#limits)) are recomputed in the writing transaction.
- More, or a hop that finds more rows than that: a `recompute` job for that table. The call returns; its `pending` names the job; the
  rows keep their old values until the job switches ([jobs](jobs.md)). The job reads the whole table once through the
  write path. It cannot be cancelled: its cause is already written.
- Inside a job, the dependants it finds are recomputed before its switch.

## What a failure leaves

- **A formula that cannot be computed never refuses the write.** The field holds its fallback: `result.default`, else
  null if the type admits null, else `0`, `""` or `false`. The row's note lists each failed occurrence in computing
  order: `path`, the library's `reason` (`division-by-zero`, `non-finite`, `limit`, `upstream`, …) and, for
  `upstream`, `from`: the field of this row where it began, or the link or backlink of this row the read came through.
  Never a row id. A row with no failure has no note.
- A note is part of the row: a change of the note alone is a changed row for diff, history and partial commit.
- **A recompute job that fails** leaves its table and every table that reads it `stale`: commit, change set publish
  and import are refused with `stale` until a later recompute of those tables switches (write the source again) or the
  Draft is reverted.

## Cycles and schema refusals

At every schema save, the plugin checks the formulas of every table at the point together, as one graph by field
across tables; the link and the sort field of `@referrers(…)` are reads of those fields. A cycle is `invalid_data`,
also across tables or through a self link; a formula reading its own field in a neighbouring item (`@prev`, `@next`)
is no cycle. The graph is kept per set of table versions, a bounded number of sets in
a process ([Limits](../API.md#limits)); past that, the oldest goes and is built again when read. Also refused:

| Case | Refusal |
|---|---|
| an expression that does not parse, or gives another type than its field (a nullable input not narrowed) | `invalid_data` |
| an expression written in the save that reads an unknown field | `dangling_ref`, `{ table, path }` of the formula |
| a save that removes a field a formula reads, or moves one a formula of another table reads | `in_use` |
| a `result.type` outside the scalars, or a `result.default` of another type | `invalid_data` |
| a formula on an array item itself (`tags[]`); `enum`, `const` or `uniqueItems` on an object or array holding one | `unsupported` |
| an unchanged expression that would read another field after the save (a field added under a name it reads) | `invalid_data`, or `unsupported` when the same save moves the old field away |

## Migrations, partial commits, merges

- A save that moves a field rewrites every unchanged expression of that table that reads it, in `x-with.expression`
  of the use; a table rename rewrites `@referrers(…)`. A new expression binds by name. Every row of a migrated table
  is recomputed.
- A field that becomes a formula is recomputed in every row: values written in this Draft are a loss (`data_loss`
  unless `allowLoss`). A formula written plain again keeps its last values ([migrations](migrations.md)).
- A partial commit or revert recomputes what it moves. A row whose stored value or note would not match its
  computation at the result is `incomplete_selection`, naming the rows to select too.
- A merge does not compare formula fields; every merged row is recomputed ([merge](merge.md)).

## Guarantees

1. A failed formula never refuses the write: its fallback and a note per occurrence, upstream ones too.
2. Once no recompute is pending or owed, every formula value is what its expression gives on the stored rows, or its
   fallback with a note.
3. Dependants: up to the in-call limit ([Limits](../API.md#limits)) recomputed in the call; one more starts a recompute job, which ends with the same values and notes.
4. Formulas follow migrations by node identity: moved fields are rewritten, a new field under an old name is not.
5. No cycle is ever stored: a save that would make one, in a table or across tables, is refused.
6. `@referrers(…)` come in creation order, and a rename keeps every row in its place; sorted by a field, rows without a
   value come first.

## Limits

- A capped number of referrers read per row and backlink ([Limits](../API.md#limits)); backlinks only through a top-level link; no hop after a backlink.
- A formula field is a scalar, never an array item. It reads no pair, and a system field only as the id of a linked
  row.
- A dependant is recomputed on any change of the row it reads, not only of the fields it uses.
- A move rewrites expressions of its own table only: moving a field a formula of another table reads is `in_use`.
- A recompute job rewrites through the write path every row of its table; until it switches, dependants show old
  values and the Draft cannot be committed.
