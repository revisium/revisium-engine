# Row writes

Every row write goes to the Draft of a branch, in one transaction: the branch is locked, the guard table admits the
call, expected versions are checked, ids in links become row identities, the plugins prepare the rows, the rows are
validated, written and verified. A refused call writes nothing. Heavy many-row changes run as jobs instead.

Back to [How the engine works](../ARCHITECTURE.md). Where versions live: [storage.md](storage.md). Methods and
refusals: [API reference §7](../API.md#7-rows).

## Example

```ts
import { create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!);
await engine.init();
await engine.createProject('shop');
const shop = await engine.project('shop');
const draft = { branch: 'main', at: 'draft' } as const;
const code = (e: { code: string }) => e.code;

await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['price'],
  properties: { price: { type: 'number' } },
});
const a = await shop.put('main', 'products', 'lamp', { price: 20 });
const b = await shop.put('main', 'products', 'lamp', { price: 20 }); // equal: nothing stored, b.version = a.version
await shop.put('main', 'products', 'lamp', { price: 25 });
await shop.put('main', 'products', 'lamp', { price: 30 }, { expect: a.version }).catch(code); // 'conflict'
await shop.put('main', 'products', 'lamp', { price: 30 }, { expect: null }).catch(code); // 'exists'

await shop.batch('main', [
  { table: 'products', put: [{ id: 'chair', data: { price: 60 } }] },
  { table: 'products', remove: [{ id: 'sofa' }] },
]).catch(code); // 'not_found': no row 'sofa'
await shop.get(draft, 'products', 'chair'); // null: the batch wrote nothing

await shop.putMany('main', 'products',
  Array.from({ length: 600 }, (_, i) => ({ id: `item-${i}`, data: { price: i } })));
await shop.patchMany('main', 'products', { where: { data: { path: ['price'], lt: 100 } } },
  [{ op: 'replace', path: '/price', value: 0 }]); // { done: true, result: { rows: 100 } }: in the call
await shop.patchMany('main', 'products', { where: {} },
  [{ op: 'replace', path: '/price', value: 1 }]); // { job: '…', done: true, result: { rows: 601 } }: a job
```

## The methods

| Method | What it writes |
|---|---|
| `put`, `putMany` | Creates or replaces rows by id. An id the Draft shows keeps its row identity; a new id, or a removed one put again, is a new row. `putMany` takes at most 2,000 rows, else `too_large`. |
| `patch` | A JSON Patch applied to the row as stored, then written as a `put` of the result. |
| `batch` | Puts and removals of several tables as one unit (below). |
| `copy` | A new row `to` with its own identity and times and the stored data of the source: links point at the same rows. |
| `rename` | One new version of the row with the new id. References hold the row's identity, so no referrer is written. |
| `remove` | A removal version (`id` null), then the removal policies of references to it ([links](links.md)). |
| `patchMany`, `removeMany` | Many rows of one table, by ids or by a filter (below). |

A row write returns `{ version }`, the token the row shows now (a removal: its last); `putMany` returns one
per row, `batch` one per put (no entry for a removal). `pending` lists the jobs it started and does not wait for, such as a recompute ([formulas](formulas.md)).

**A no-op write.** A put, putMany row or patch whose result equals the version the Draft already shows (id, data and
plugin note) stores nothing: the row keeps its version and its times. The call still counts as a Draft write, so the
Draft's version (`draft(branch).version`) moves. Equality is checked against what the Draft sees, so a put equal to
an earlier revision's row writes nothing either.

## The path of one write

1. **Lock.** The shared advisory lock of the branch, then its row in `branch`: `for share`, or `for update` for a
   call that checks versions (below). A commit, a revert or a job's switch holds that row exclusively, so a write
   waits for it and then sees what it committed.
2. **Admit.** With `expectDraft`, the Draft's version is compared. The guard table refuses states that forbid the call
   (`job_pending`, `migration_pending`; [revisions](revisions.md#commit)).
3. **Expect.** Every expected version is checked, in the Draft as read (`conflict`), then create-only rows (`exists`).
4. **Encode.** Ids written in reference fields become row identities, against the call's own rows first, then the
   Draft (`dangling_ref`). An id given twice in one call is `exists`.
5. **Prepare.** The built-ins check (`upgrade_required`), then the plugins: formulas computed, files marked pending,
   system fields dropped.
6. **Validate** against the table's schema ([schemas](schemas.md)): `invalid_data`, naming the rows.
7. **Before.** Each reference to a row takes that row's key lock, shared; a removal takes its row's key exclusively.
   Then the version is stored at the Draft number, replacing this Draft's earlier version of the row.
8. **After.** References are verified on the fresh state (`dangling_ref`); dependent formula rows are recomputed.
9. **Commit.** The Draft's version moves (a touch), the audit facts are written, the transaction commits.

The transaction is read committed: each check runs in a later statement than the lock it relies on, so it sees every
writer that committed before.

## Times

- `createdAt` is the time of the row's first write. It is one value on every branch, also after a merge. `copy` and a
  removed id put again make a new row with a new `createdAt`.
- `updatedAt` is the time its data last changed. A rename and a no-op write keep it; an edit back to Head's data gives
  Head's value again; a migration keeps it.
- All rows written in one call share one time: the start of its transaction, in UTC
  (`2026-12-22T09:30:00.000Z`).

## Expected versions

- `expect: <version>` (`put`, `putMany` per row, `patch`, `rename`, `remove`, `copy`'s source, `batch` per row): the
  row's version in the Draft must still be that one, else `conflict`. The version also covers the ids its links show,
  so a renamed target is a `conflict` too ([links](links.md)). Without `expect` the last write wins.
- `expect: null` (`put`, `putMany`, a `batch` put): the row must not exist, else `exists`, naming the rows. It is
  checked after the versions, so a stale version and a taken id together give `conflict`.
- `expectDraft` (`with({ expectDraft })`): the Draft's version, `<Draft number>.<count of committed write
  transactions>`, must be the one given, else `conflict`. The call takes the branch row `for update`, so no writer is
  in flight when it compares.

## Locks and concurrent writers

| Call | Branch row | Key locks |
|---|---|---|
| `put`, `putMany`, `rename`, `remove` without `expect` | `for share` | each referenced row, shared; a removed row, exclusive |
| the same with `expect`, any call with `expectDraft` | `for update` | the same |
| `patch`, `patchMany`, `removeMany`, `copy`, `batch` | `for update` | the same |
| `remove` of a row others may repair (`clear`, `remove-item`) | as above | the branch's whole key space, exclusive, first |

Key locks are taken in hash order, so writers never wait on each other in a cycle; more than 500 keys take one
branch-wide lock instead. What two writers get:

- Two puts of one existing row: both succeed; the later commit wins.
- Two creates of one new id: one gets `conflict`, and its retry replaces. With `expect: null`, the retry gets
  `exists`.
- A checked write waits for every write in flight, then compares: it never admits a version that moved.
- Two patches, or two batches, run one after the other: two patches of different fields of one row both land.
- A put linking a row and the removal of that row meet on its key: either the put commits first and the removal sees
  the referrer, or the removal commits first and the put is `dangling_ref`.

## Batch

`batch` is one transaction. Its order: more rows than [Limits](../API.md#limits) allows is `too_large`; then every `expect` (`conflict`); a table
that does not exist (`not_found`); a row given twice, also as a put and a removal (`exists`, naming the first such
row `{ table, id }`); a removal of an id no row
holds (`not_found`). Then the puts are written together: they may link each other in any order, and formulas see the
whole batch. Then the removals are staged and their policies run on the rows that stay. Any refusal leaves nothing.

## Many rows

`patchMany` and `removeMany` take `{ ids }` (capped, [Limits](../API.md#limits), else `too_large`; an id no row holds is `not_found`) or
`{ where }` (the query language, [queries](queries.md)). The call locks the branch row exclusively and selects:

- **Inline**: up to the inline limit ([Limits](../API.md#limits)), changed in the call through the same path as `put`. `result.rows` counts the rows
  written or removed; a row the patch leaves as it was is not counted.
- **Job**: more rows than that, or a filter a big table would refuse to scan. The call starts a `patchMany` or
  `removeMany` job; reads show the old rows until it switches ([jobs](jobs.md)).

Both sizes behave the same: one patch per row; an operation that fails on any row refuses the whole call, naming the
row. Removals are all staged first, then the policies run on the rows that stay. Both are `job_pending` while a
migration job is queued or running.

## Guarantees

1. A refused call changes nothing: the Draft and its version stay as they were.
2. An equal put changes nothing, so the version read before it still holds.
3. Of two concurrent creates of one new id, one gets `conflict` and its retry replaces; batches queue.
4. A checked write is refused `conflict` when the row's version, or an id it showed, moved since the read.
5. A rename keeps the row's identity and writes no other row; a removed id put again is a new row.
6. A batch is all or nothing; `patchMany` and `removeMany` give the same result inline and as a job.

## Limits

- One branch takes one checked writer at a time: `patch`, `batch`, `copy` and every call with `expect` take the branch
  row exclusively, so they do not run in parallel with any other write of that branch.
- `putMany`, `batch` and an id list are capped (`too_large`, [Limits](../API.md#limits)); more rows go through an import.
- A removal repairs a capped number of referring rows in one call ([Limits](../API.md#limits)) ([links](links.md)).
- A patch cannot `copy` or `test` (`unsupported`; use `expect`), nor write into computed fields.
- A no-op write stores nothing but still moves the Draft's version: a caller holding the older version as
  `expectDraft` gets `conflict` though the Draft shows the same content.
