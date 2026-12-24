# Audit

The audit module records who did what: a journal of calls and job phases, and at its finest level who wrote each row.
It is optional. The engine notes facts while a call runs and hands them to the module in the same transaction, so a
call that commits has its record and a call that is refused has none. The module keeps its records in tables of its
own and reads the engine's tables to answer `blame`, `history` and `editors`.

Back to [How the engine works](../ARCHITECTURE.md). Methods and their results:
[API reference §17](../API.md#the-audit-module-audit-from-revisiumengine). Tasks with code:
[GUIDE-versions.md](../GUIDE-versions.md#audit). Measured costs: [OPERATIONS.md](../OPERATIONS.md#audit).

## Example: two editors and a commit

```ts
import { audit, create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!, [], { audit: audit({ level: 'edits' }) });
await engine.init(); // makes the module's tables too
await engine.createProject('shop');
const shop = await engine.project('shop');
const ann = shop.with({ actor: { id: 'ann' } });
const bob = shop.with({ actor: { id: 'bob' } });
const head = { branch: 'main', at: 'head' } as const;
const draft = { branch: 'main', at: 'draft' } as const;

await ann.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['price'],
  properties: { price: { type: 'number' } },
});
await ann.put('main', 'products', 'lamp', { price: 20 });
await bob.put('main', 'products', 'desk', { price: 40 });
await ann.commit('main', { message: 'first prices' });
await bob.put('main', 'products', 'lamp', { price: 25 });

await shop.audit.log({ edits: true });
// newest first: bob put (edits), ann commit (changes), bob put, ann put, ann createTable (changes),
// createProject by 'unknown' (admin)
await shop.audit.blame(head, 'products', 'lamp');
// { writer: { by: { id: 'ann' }, op: 'put', recordedAt },
//   revision: { rev: '17179869184', by: { id: 'ann' }, message: 'first prices', partial: false } }
await shop.audit.blame(draft, 'products', 'lamp'); // { writer: { by: { id: 'bob' }, op: 'put', recordedAt } }
await shop.audit.editors(draft); // { items: [{ by: { id: 'bob' }, rows: 1 }] }
await shop.audit.editors(head);  // { items: [{ by: { id: 'ann' }, rows: 1 }, { by: { id: 'bob' }, rows: 1 }] }
await engine.audit.eraseActor('bob'); // { records: 2 }; bob's records now read 'erased'
```

## Facts and where each is noted

The engine notes a fact at the place that makes the effect, and only of the kinds the module takes at its level. A fact
holds numbers and uids, never row data, row ids or schema documents.

| Fact | Noted when |
|---|---|
| `rows` | row versions are stored in a Draft or a job's generation: put, putMany, patch, batch, copy, merge, a plugin's write, a recompute, a bulk job; a rename (`op: 'rename'`) and a removal (`op: 'remove'`); a piece an `apply` loads (table-wide, no uids) |
| `commit` | a full commit; a partial commit or a change set's publish, with how many rows and fields it took |
| `revert` | a full revert; a partial revert, with its counts |
| `merge` | a merge has written its changes: the source point, how many changes, how many conflicts were resolved |
| `schema` | a migration job starts: the tables it changes and how many steps |
| `job` | a call queues a job (`queued`); a migration's or bulk job's switch (`visible`); its cleanup ends it `failed` or `cancelled` |
| `squash` | a squash deletes revisions: the revisions removed |
| `scope` | a project is made, deleted, restored or purged; branches are deleted, restored or purged (a cascade names them all) |

Catalog rows and an import's pieces note no `rows` fact: an import keeps the package's dates, so its rows have no
writer.

## The flush rule

- The facts of a call collect in its context. Before each write transaction of the call commits, they go to the module
  in that transaction, together with the call: its method, arguments, project, actor and request id.
- A call is recorded even without facts: the call itself may be the event. A job's step is recorded only with facts.
- A job's step records its facts before the step commits. A step that rolls back loses its facts with its work; a
  replay group rolled back to its savepoint drops the facts noted after it.
- A dry run, a dry job, a refused call and a replay of a stored request record nothing. Reads record nothing.
- A record that fails refuses the call, or makes the job's step retry. Nothing of it is kept.
- At a commit, the module queues its cut (below) at most once an hour per engine instance.

## Levels

Each level records what the one before it records, and more.

| Level | Records |
|---|---|
| `off` | nothing; the reads still answer what is stored |
| `admin` | project and branch lifecycle, forks, pins, retention settings, squashes and the queueing of a squash run, forgotten request ids and file keys, the module's own settings |
| `changes` (default) | + commits, change set publishes, reverts, merges, imports, applies, schema and definition saves, table creates, renames and deletes, upgrades, `patchMany`, `removeMany`, `ensureIndex`, `cancelJob`, and the phases of each job (a recompute's only when it fails) |
| `edits` | + who wrote rows: one edit per call or job step, branch, table and op, with the rows' uids and count; a recompute's `queued` and `visible` |

- The level is held by each engine instance: `audit({ level })` or `audit.setLevel`. A change of level is an event,
  also from or to `off`. `setLevel` checks the level in its transaction and sets it once that transaction has
  committed: a change whose event or commit fails is refused and leaves the level as it was, it never undoes a change
  made meanwhile, and a replay of a stored request changes nothing.
- Below `edits` a row write sends no extra statement. At `edits` it sends one, in the same transaction.

## The writer join

`blame`, `history` and `editors` find a row's writer by joining the row's version to the edits:

- The writer of a version is the edit that stamped its `updatedAt`: an edit of the project, on a branch the point
  sees, with the row's uid (or table-wide on its table), recorded in the same millisecond as the version's
  `updatedAt`. The version's own branch wins, then an edit of the row over a table-wide one, then the later edit.
- A removal's writer is the removal edit at or after the version's time. A rename never becomes a writer.
- A write equal to the stored row and a migration keep the row's `updatedAt`, so they keep its writer. A merge makes the
  merger the writer of the rows it changed.
- `revision` in `blame` names the revision that first shows the version on its branch, and the actor of that commit's
  event (`'unknown'` without one). A Draft version has none.
- `editors(at)` takes the rows that differ at the point from the revision before it (a Draft: from Head), net, and
  whose id or `updatedAt` differ. It joins a capped number of them ([Limits](../API.md#limits)), counts them per writer, and says `more: true` when
  there are others. A row with no writer counts as `'unknown'`.
- A row has no writer when it was written below `edits`, before the module was added, by an import, or longer ago than
  the edits window.

`by` reads `{ id }`, `'unknown'` (a call without an actor), `'system'` (a recompute, or a job no recorded call queued) or `'erased'`.
Any other job's step is recorded as the actor of its `queued` event.

## Retention, digests and erase

- **Windows.** Events and edits are each kept for a window: `'<n>d'`, `'<n>h'`, `'<n>m'`, `'<n>s'` or `null`
  (forever). The defaults are `events: null`, `edits: '90d'`; `audit({ keep })` changes them for an engine until
  `audit.setKeep` stores windows for the whole database. Another value is `invalid_data`.
- **The cut.** An upkeep job of the module (kind `owner`, key `audit-cut`). Each step deletes up to 10,000 of the oldest
  edits out of their window and adds each to the digest of its day (UTC), branch, actor and table; then up to 10,000
  of the oldest events out of theirs, and the digests of days before the events window. It is done when a step deletes
  fewer than 10,000 of each. `audit.cut()` runs one step at once.
- **A purged project.** Its edits go at the next cut, without a digest. Its events stay until their window ends, and the
  root reads them with `audit.log({ project })` by the project's number.
- **Digests.** `digests()` pages what the cut left: per day, branch, actor and table, how many edits and rows.
- **Erase.** `audit.eraseActor(id)` removes the id from every record: the records stay and read `'erased'`. The erase
  is itself an event, `{ records }`, without the id. Row data, revisions and commit messages are not touched.

## Not recorded

- Reads, dry runs, refused calls, replays of a stored request.
- Row data, row ids and schema documents: an event's `detail` holds the call's named arguments (branch, table, name, a
  commit's message) and what the engine noted.
- Calls outside the lists above, such as change set edits; at levels below `edits`, row writes.
- Anything when the engine runs without the module: then no fact is noted and no audit table exists.

## Guarantees

The guarantees hold within the windows: a cut removes events and edits out of their window, while the revisions and
rows they recorded may stay readable.

- Every actor of an event is in the module's actor table.
- At level `changes`, every revision has one commit event, except the first revision of a project. The revision of
  every commit event exists, or a squash or its project's purge removed it.
- At level `changes`, a job with phases has one `queued` event, one `visible` if it is done, one `failed` if it failed,
  at most one `cancelled`; a dry job has none.
- At level `edits`, every version a Draft or Head shows has an edit of its uid, or of its table, at its `updatedAt`
  instant, unless it is dated before the project's first edit.
- No two edits of one job name one uid at one instant; the edits of a `patchMany` or `removeMany` job count the rows
  it wrote.
- After an erase, the id is nowhere in the journal.

## Limits

- **Same millisecond.** The join matches by the instant the engine stamps, to the millisecond. Two writes of one row on
  one branch in the same millisecond show the later one. In `editors`, a row whose version is stamped in the same
  millisecond as its version at the revision before is not counted.
- **A table deleted whole.** `editors` does not list its rows; the `deleteTable` event names who deleted it.
- **Packages and migrations.** An import's rows have no writer, an apply's rows have its table-wide edit per piece as
  writer, and a migration never becomes a row's writer: it keeps `updatedAt`, so the earlier writer stays.
- **A partial commit by fields.** The published row takes the Draft row's `updatedAt`, so the edit left in the Draft
  for that row is not listed by `editors` until the row is written again. `blame` and `history` are not affected.
- **A recorder of one's own.** The module is the only recorder: the `Recorder` type is opaque in 1.0, so a host cannot
  record facts some other way.
- The level is per engine instance; the windows are per database. Several processes must each set the level.
- `digests` pages by position: a cut that runs between two pages can shift them.
