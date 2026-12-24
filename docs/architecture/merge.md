# Merge

`merge(branch, from)` brings the changes that a source point made since the base into the Draft of a target branch.
The source point is a Head, a revision or a Draft of any branch of the project. The merge is three-way. It compares
the base, the target's Draft and the source, by row identity, then by object field. It writes the result as ordinary
Draft writes, which the target then commits (also partially) or reverts as usual. A conflict refuses the whole merge.

Back to [How the engine works](../ARCHITECTURE.md). Merge records and squash: [revisions.md](revisions.md). Method and
refusals: [API reference §4](../API.md#4-branches-and-merge).

## Example: two merges from one branch

```ts
import { create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!);
await engine.init();
await engine.createProject('shop');
const shop = await engine.project('shop');
await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['title', 'price'],
  properties: { title: { type: 'string' }, price: { type: 'number' } },
});
await shop.put('main', 'products', 'lamp', { title: 'Lamp', price: 20 });
await shop.put('main', 'products', 'desk', { title: 'Desk', price: 40 });
const r2 = await shop.commit('main');
await shop.fork('feature', { branch: 'main', at: 'head' });

await shop.put('feature', 'products', 'lamp', { title: 'Lamp', price: 30 });
const f1 = await shop.commit('feature');
await shop.merge('main', { branch: 'feature', at: 'head' }); // result { changes: 1 }
const r3 = await shop.commit('main');

await shop.put('main', 'products', 'lamp', { title: 'Lamp', price: 40 });
await shop.commit('main');
await shop.put('feature', 'products', 'desk', { title: 'Desk', price: 45 });
await shop.commit('feature');
await shop.merge('main', { branch: 'feature', at: 'head' }); // result { changes: 1 }: the desk
await shop.get({ branch: 'main', at: 'draft' }, 'products', 'lamp'); // data { title: 'Lamp', price: 40 }
```

- The first merge compares from r2, the fork point. Only `feature` changed the lamp, so main takes price 30.
- The first merge was whole, and main committed it in r3. So the second merge compares from f1, not from r2. Since
  f1, only main changed the lamp (to 40), so main keeps 40. Only feature changed the desk, so main takes 45.
- Had the first merge been a cherry-pick (`select: [{ table: 'products', id: 'lamp' }]`), the base would still be r2.
  The second merge would then see the lamp's price changed on both sides (20 → 40 and 20 → 30): `merge_conflict` at
  `['price']`.

## The base

Every merge inserts a record into the `merged` table. The record holds the target, the source, the source point, the
target Draft number that took it, and whether the merge was whole.

- **Base.** The base is the newer of two points. The first is the newest committed revision that both the target's
  Draft and the source point see. The second is the newest recorded source point of a whole merge whose target Draft
  number the target sees, and which the source point sees. A merge committed in the target, or still in its Draft,
  counts. So does a merge into an ancestor of the target, made before the fork. If no point qualifies, the base is an
  empty state.
- **Whole.** A merge is whole when it took a revision or a Head, not a Draft, and had no `select`. Three things make
  the merges of the target's current Draft not whole: a full revert, a partial commit and a partial revert. The next
  merge then compares from an older point.
- **Credit.** The engine collects the source's rows at every point that a merge into the target's lineage recorded and
  that the source point sees. If the target's row equals one of those rows, the merge treats it as unchanged by the
  target. Example: main cherry-picks the lamp at price 30 from feature and commits. Feature then sets 35. The next
  merge takes 35 with no conflict, although the base is still the fork point.
- **Records.** A target holds one record per source point. A later whole merge of the same point marks the record
  whole; a later merge that is not whole leaves it as it was. Squash keeps every recorded source point. A purge of
  either branch removes the records: [revisions.md](revisions.md#merge-points).

## Three-way, per table, row and field

The candidates are the rows and catalog rows (tables, definitions) whose state at the source point differs from the
base. Each has three versions: the base's (b), the target Draft's (o) and the source's (t). Credit replaces b with o.

1. **Row.** If o equals t, or t equals b, the target keeps o. If o equals b, it takes t. Otherwise, a row missing
   from one of the three is a conflict, unless both sides added it with equal data: the target keeps its row.
2. **Id.** The id follows the same rule: a rename on one side wins. Two different renames are a conflict on the row.
3. **Field.** The data merges by object key, recursively, with the same rule at each key. A key that one side removed
   is removed, unless the other side changed it. An array is one value. A union value and a link pair also count as one
   value. A field changed to different values on both sides is a conflict at its path.
4. **Tables and definitions** merge as catalog rows by the same steps. Their schema is one value and is never merged
   by key. A table where the target added or changed rows counts as changed by the target.

Formula values are left out of all three versions and computed again when the merged row is written. System fields
are not stored. So neither conflicts; a row whose data the merge changes gets `updatedAt` = the time of the merge.

Rows that only the target changed are not candidates and stay as they are, except under a schema change the merge
takes (below). A second merge of the same point changes nothing.

## Conflicts

Each case below forks two branches from main's Head. `theirs` commits a change, `ours` changes its Draft, then ours
merges theirs. The comments show the results. A new database, with `engine` and `shop` set up as in the example above:

```ts
await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['title', 'price'],
  properties: {
    title: { type: 'string' }, price: { type: 'number' }, note: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
  },
});
await shop.put('main', 'products', 'lamp', { title: 'Lamp', price: 20, tags: ['home'], note: 'warm' });
await shop.put('main', 'products', 'desk', { title: 'Desk', price: 40, note: 'oak' });
await shop.commit('main');

let n = 0;
type Edit = (branch: string) => Promise<unknown>;
async function both(theirs: Edit, ours: Edit, opts = {}) {
  const [o, t] = [`ours${++n}`, `theirs${n}`];
  await shop.fork(o, { branch: 'main', at: 'head' });
  await shop.fork(t, { branch: 'main', at: 'head' });
  await theirs(t);
  await shop.commit(t);
  await ours(o);
  try {
    return (await shop.merge(o, { branch: t, at: 'head' }, opts)).result;
  } catch (e: any) {
    return { code: e.code, subjects: e.subjects };
  }
}
const set = (id: string, field: string, value: unknown): Edit => (b) =>
  shop.patch(b, 'products', id, [{ op: 'replace', path: `/${field}`, value }]);
const stool = (title: string): Edit => (b) => shop.put(b, 'products', 'stool', { title, price: 15 });
const maxTitle = (value: number): Edit => (b) =>
  shop.patchSchema(b, 'products', [{ op: 'add', path: '/properties/title/maxLength', value }]);

await both(set('lamp', 'title', 'Desk lamp'), set('lamp', 'price', 25));
// { changes: 1 }: the lamp is { title: 'Desk lamp', price: 25, … }
await both(set('lamp', 'price', 25), set('lamp', 'price', 25)); // { changes: 0 }
await both(set('lamp', 'price', 30), set('lamp', 'price', 25));
// merge_conflict [{ table: 'products', id: 'lamp', path: ['price'] }]
await both(set('lamp', 'price', 30), set('lamp', 'price', 25),
  { resolve: [{ table: 'products', id: 'lamp', path: ['price'], take: 'theirs' }] }); // { changes: 1 }: price 30
await both(set('lamp', 'tags', ['home', 'sale']), set('lamp', 'tags', ['home', 'new']));
// merge_conflict [{ table: 'products', id: 'lamp', path: ['tags'] }]: an array is one value
await both(set('desk', 'price', 50), (b) => shop.remove(b, 'products', 'desk'));
// merge_conflict [{ table: 'products', id: 'desk' }]
await both((b) => shop.rename(b, 'products', 'lamp', 'lamp-b'), (b) => shop.rename(b, 'products', 'lamp', 'lamp-a'));
// merge_conflict [{ table: 'products', id: 'lamp-a' }]: named by the target's id
await both((b) => shop.rename(b, 'products', 'lamp', 'desk-lamp'), set('lamp', 'price', 25));
// { changes: 1 }: desk-lamp with price 25
await both(stool('Stool'), stool('Stool')); // { changes: 0 }: equal rows added with one id; ours stays
await both(stool('Stool'), stool('Bar stool'), { resolve: [{ table: 'products', take: 'theirs' }] });
// merge_conflict [{ table: 'products', id: 'stool' }]: two different rows, one id; resolve does not decide it
await both(maxTitle(40), maxTitle(60)); // merge_conflict [{ table: 'products' }]
await both(set('lamp', 'price', 30), (b) => shop.deleteTable(b, 'products')); // merge_conflict [{ table: 'products' }]
await both((b) => shop.deleteTable(b, 'products'), stool('Stool')); // merge_conflict [{ table: 'products' }]
await both(maxTitle(5), async (b) => {
  await maxTitle(60)(b);
  await shop.commit(b);
  await stool('Tall stool')(b);
}, { resolve: [{ table: 'products', take: 'theirs' }] });
// merge_conflict [{ table: 'products', id: 'stool' }]: the merged schema refuses the target's row
```

| Conflict | Subject |
|---|---|
| The same field changed to different values (an array, a union value, a link pair: as a whole) | `{ table, id, path }` |
| Removed on one side, changed on the other | `{ table, id }` |
| Renamed to different ids | `{ table, id }`, the target's id |
| A schema changed on both sides, or a table removed on one side and changed on the other (rows count) | `{ table }` |
| Rows added on both sides with one id and different data | `{ table, id }` |
| A row change in a table the target removed | `{ table }` |
| A target row the merged schema refuses, when the steps are not replayed (below) | `{ table, id }` |

A conflict refuses the whole merge with `merge_conflict`, and nothing changes. `subjects` lists the conflicts that the
three-way step finds, the first ten as every refusal names them; a merge again after resolving them names the next. The id and schema checks run after that step, each in one pass, so a merge that fails them names
only the conflicts of that check. `resolve: [{ table, id?, path?, take: 'ours' | 'theirs' }]` decides the three-way
conflicts of a table, a row or a field, and everything below it: the first four rows of the table. A `resolve` with
only `table` decides the schema and every row of the table.

## Schema changes

- A schema that only the source changed is taken. If the table already exists in the target, this becomes the Draft's
  one migration. If the Draft already holds one, the merge is refused with `migration_pending`.
- **Replay.** Each table keeps a migration log ([migrations.md](migrations.md)). If the target's log is a prefix of
  the source's, the merge replays the source's later steps on the target's rows. That means every row the target added
  or changed since the base, and the target's version of every row both sides changed. All other rows take the
  source's state.
- A value that a replayed cast cannot convert refuses with `cast_failed`, naming the rows.
- **Loss.** A replayed step can erase a value of a row that the target edited in its current Draft, where that value
  differs from the target's Head. That is `data_loss`, naming the rows, unless the merge passes `allowLoss: true`. The
  rule is narrow. Values that the target holds from its Head are erased without consent; its Head keeps them.

```ts
const dropNote: Edit = (b) => shop.migrate(b, [{ op: 'remove', table: 'products', path: ['note'] }]);
await both(dropNote, set('lamp', 'note', 'cold')); // data_loss [{ table: 'products', id: 'lamp' }]
await both(dropNote, set('lamp', 'note', 'cold'), { allowLoss: true });
// { changes: 3 }: the schema, the lamp and the desk; neither keeps a note, and only the lamp needed consent
```

- If the logs diverged, for example after a `resolve` that took the source's schema over a step of the target's own,
  nothing is replayed. The target's added and changed rows must then match the merged schema; a row that does not is a
  conflict (the last case above).
- A definition's step travels whole. It also reaches the places where the target uses the definition and the source
  does not: its ops replay over every row of that table, and the step joins the table's log. If the source also
  changed that table, the merge is refused with `unsupported`.
- A merge is refused with `unsupported` when the merged steps stop a field being a formula on rows that the source
  never computed it for.
- If the two points hold different versions of a built-in, the merge is refused with `upgrade_required`. Upgrade the
  older side first.

## Selection

- `select` takes only the listed changes, in the shape of a partial commit: tables, rows, or fields of a row. A name
  or id may be the source's, the base's or the target's.
- A selected field takes the base row with that field from the source, then merges it three-way like any row.
- These are refused with `incomplete_selection`:
  - a row of a table that the target lacks, without the table;
  - a row that links to a row new in the source, without that row;
  - part of one schema step, naming the rest.
- A merge with `select` is not whole, so the next merge still compares from the older base. Credit keeps the rows the
  selection took from conflicting.

## How it is written

- The merge runs in one transaction, in the call, and is not a job. It locks the target's branch row exclusively. A
  source Draft is locked exclusively too, so it does not change during the merge. A source Head or revision gets a
  shared lock on its branch row.
- The guard refuses with `job_pending` while the target, or a source Draft, has an unfinished job that guards the Draft
  ([jobs.md](jobs.md#kinds)).
- The writes go in this order: table removals and renames, then schemas, then row removals, renames and puts. Puts run
  `prepare` and are validated. A rename onto an id that another rename frees waits under its uid, so swaps and chains
  work.
- Then every `after` hook runs against the merged state. A link to a missing row is `dangling_ref`. Removing a row the
  target still links is `in_use`. Data that fails its schema is `invalid_data`.
- The result is `{ changes }`: the rows and tables written, replayed rows included. Index builds of changed tables are
  listed in `pending` and run as jobs ([jobs.md](jobs.md)). Change sets are not merged; items whose rows are back at
  their Head state leave their set.

## Guarantees

- A merge is atomic. It writes everything or, on any refusal, nothing.
- After a merge, no table and no row holds an id twice (`merge_conflict`).
- A change made on only one side since the base is taken without a conflict.
- Merging the same source point twice changes nothing the second time.
- Every merged write passes the same schema check and plugin hooks as a `put`.
- An uncommitted value of a row edited in the target's Draft is never erased by a replayed step without
  `allowLoss: true` (`data_loss`).

## Limits

- Every merge reads the changes of both branches since the base, also with a `select` of one row. Taking a schema
  adds the target's changed rows of that table, or all its rows when a definition step reaches a place only the target has.
- Merges are by object key: an array, a union value or a schema is one value; two different changes to it conflict.
- `resolve` cannot decide unequal rows added with one id, a change in a table the target removed, or a target row
  the merged schema refuses: change the target, then merge again.
- Equal rows added with one id on both sides stay two rows: a later source change conflicts, its removal is lost.
- A merge from a Draft is never whole, so the next merge compares from an older base. Commit the source first.
