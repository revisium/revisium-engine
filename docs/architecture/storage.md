# Storage

The engine keeps the rows, tables and schemas of every project in one table of row versions, `ver`, in the PostgreSQL
schema `revisium`. Each version carries the number of the revision that wrote it, and its data never changes once that
revision is committed. A reader sees, for each row, the newest version that its branch and that branch's ancestors
wrote up to the reader's point.

Back to [How the engine works](../ARCHITECTURE.md). Revisions, branches and squash: [revisions.md](revisions.md).

## Example: one row across three revisions

```ts
import { create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!);
await engine.init();
await engine.createProject('shop'); // r1
const shop = await engine.project('shop');

await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['price'],
  properties: { price: { type: 'number' } },
});
await shop.put('main', 'products', 'lamp', { price: 20 });
const r2 = await shop.commit('main');
await shop.put('main', 'products', 'lamp', { price: 25 });
const r3 = await shop.commit('main');
await shop.rename('main', 'products', 'lamp', 'desk-lamp');
const r4 = await shop.commit('main');
await shop.remove('main', 'products', 'desk-lamp'); // in the Draft

await shop.get({ rev: r2.rev }, 'products', 'lamp'); // data { price: 20 }
await shop.get({ rev: r3.rev }, 'products', 'lamp'); // data { price: 25 }
await shop.get({ branch: 'main', at: 'head' }, 'products', 'desk-lamp'); // data { price: 25 }
await shop.get({ branch: 'main', at: 'draft' }, 'products', 'desk-lamp'); // null
```

The row's versions in `ver`, once the seal (below) has run. `tbl` is the uid of `products` and `uid` the row's
identity (both random); `branch` 2 is `shop`'s `main` (1 is `default`'s). `seq` and `ended` are revision numbers:

| seq | branch | tbl | uid | id | data | ended |
|---|---|---|---|---|---|---|
| r2 | 2 | `4631…` | `d868…` | `lamp` | `{"price": 20}` | r3 |
| r3 | 2 | `4631…` | `d868…` | `lamp` | `{"price": 25}` | r4 |
| r4 | 2 | `4631…` | `d868…` | `desk-lamp` | `{"price": 25}` | null |
| Draft | 2 | `4631…` | `d868…` | null | null | null |

Each read sees the newest version at or below its number: r2 the first, r3 the second, Head (r4) the third. The Draft
sees the last one, whose `id` is null, so the row does not exist there. The rename is a new version under the same uid;
the removal is a version with `id` null.

The table itself is a version too: a row of the catalog table (`tbl` = `00000000-0000-0000-0000-000000000000`) with
`id` `products` and `data` `{ "schema": … }`, written at r2.

## Revision numbers

Every number comes from one sequence that hands out blocks of 2^32 (4294967296). A new Draft, a new project's first
revision and a job's generation each take the next block's number. In a new database, `default` takes 4294967296 and its
Draft 8589934592; then the example's numbers are r1 12884901888, r2 17179869184, r3 21474836480, r4 25769803776 and the
Draft 30064771072. A commit keeps the Draft's number as the revision's; the numbers below a Draft in its block are for
its partial commits and full reverts ([revisions.md](revisions.md#partial-commit-and-revert)).

## Tables

| Table | Holds |
|---|---|
| `ver` | Row versions: `tbl`, `uid`, `seq`, `branch`, `id`, `data`, `note` (plugin side values), `ended`, `created`, `updated`. `id` null marks a removal. |
| `project` | Projects by name; soft delete time and retention policy. |
| `branch` | Per branch: `head` (last committed revision, 0 = none), `draft` (the Draft number), `forked_from`, the Draft's migration flag and tables, its change sets. |
| `rev` | One row per committed revision: number, branch, time, message, pin. |
| `lineage` | Which branches a branch sees, and up to which revision of each. |
| `sealed` | Per branch, the revision up to which `ended` is set. |
| `continued` | A job's generation or a partial commit's revision that keeps the version tokens of a Draft. |
| `merged` | Merge records: target, source, source point ([merge.md](merge.md)). |
| `job`, `dirty`, `lease` | Background jobs, the rows written while a job runs, and the leases of their attempts. |
| `idx` | Declared physical indexes and whether each is built. |
| `request`, `touch` | Stored request results; the touches that make up a Draft's version. |
| `stale`, `set_left` | Tables a failed recompute left stale; rows that left a change set. |
| `format` | The storage format of the engine and of each plugin or module that owns tables. |

## Visibility

One SQL function, `visible(uid, seq, branch, rev)`, decides what a reader sees. A reader is a branch and a revision
number. Version `(uid, seq)` is visible when it is the newest version of `uid` written by a branch in the reader's
lineage, at or below that branch's cut. The cut of an ancestor is `least(lineage.upto, rev)`.

```
main     lineage: (main, upto ∞)
staging  forked from main at r3
         lineage: (main, upto r3), (staging, upto ∞)
```

A reader of `staging` sees `main`'s versions up to r3 and its own up to its point. A visible version with `id` null
means the row does not exist at that point. Rows never carry a project: a project reaches its rows only through its
branches.

## Read consistency

- Each read call (`get`, `list`, `query`, `count`, `search`) resolves its point and reads its rows in one read-only,
  repeatable-read transaction. It never shows half of a commit, a job's switch or a sweep.
- Two read calls are two snapshots. Two reads of a Draft can straddle a commit or a switch: the second may see a new
  Draft number and rows the first did not.
- A write's own result (its version, the Draft's token) is read inside the write's transaction.

## Draft over Head

- A branch's Draft is a revision number with no `rev` row until it is committed.
- Every Draft write stores a version at `seq` = the Draft number. A second write of the same row in the same Draft
  replaces that version in place, so a Draft holds at most one version per row. A write equal to the version the Draft
  already sees is not stored.
- A Draft read uses the Draft number as its revision: it sees Head and every committed ancestor version, with the
  Draft's own versions on top. A Head read uses `head`; the Draft's versions lie above it.
- A commit inserts the `rev` row, sets `head` to the Draft number and gives the branch a new Draft number. It copies and
  moves no version. Its total cost can still grow with the Draft: the check that the Draft differs from Head examines
  every changed candidate when the edits cancel out, and the plugins' `beforeCommit` hooks run first.
- A full revert sets the Draft number to one below its own, so all the Draft's versions are invisible at once. A
  `revert` job then deletes them.
- A job builds its result at a generation G above the Draft number D, invisible to Draft readers. Writes made at D
  meanwhile are recorded in `dirty` by a trigger and replayed into G. Then it publishes in one of two ways:
  - **switch**: `draft` becomes G; the versions at D that G does not replace are moved up to G;
  - **fold**: when G holds at most 1,000 versions and fewer than D, they replace their versions at D and take D's
    number. The Draft keeps its number and gets a touch.

## The seal

`ended` is the number of the next version of the same row written by the same branch. It is set only for committed
history:
- Every commit statement also queues a `seal` job for its branch. The job is keyed, so a branch has at most one
  waiting.
- The seal walks the versions the branch wrote in (`sealed.upto`, Head] in chunks of 1,000 and sets `ended` on the
  version before each one. Then `sealed.upto` becomes that Head.
- `ended` is a hint, never the rule. Every read, Draft reads too, skips a version whose `ended` is at or below its
  lowest cut, using an index range, before it calls `visible()`, which decides. No Draft write, job, switch or revert
  writes `ended`.
- Until the seal has run, reads are still correct: they pay one `visible()` probe for each superseded version.

## Version tokens

Every row read and every row write returns the row's `version`. It is the number that wrote the version, a hash of the
row's uid, id and data, and a hash of the ids its references show at the reader's point:

- A Draft overwrites in place, so the data hash is what changes between two writes in one Draft.
- Renaming a link's target changes the referrer's token, though the referrer's stored data stays the same; a checked
  write with the old token is then `conflict` ([writes.md](writes.md)).
- A job's switch and a partial commit move versions to another number; `continued` maps that number back to the
  Draft's, so the tokens stay.
- A table's token (from `schema`) is a hash of its catalog row's uid and document without the migration log, with no
  number: a migration step logged on it, a rename, a commit or a fork keep it.

The Draft has a token of its own, its number and its touches: [revisions.md](revisions.md#commit).

## Indexes

On `ver`:

| Index | Serves |
|---|---|
| primary key `(uid, branch, seq)` | a row's versions; the `visible()` probe |
| unique `(tbl, id, seq)` | a table's rows in id order; lookup by id |
| `(branch, seq, tbl, id)` | the versions written at a number or in a range: diff, seal, squash, jobs, export |
| `(branch, seq, uid) where id is null` | removals, for the squash's second pass |
| `(branch, id, seq) where tbl::text = '00000000-…'` | catalog rows, read by the reader's lineage branches |

Declared indexes (`x-indexes` and the value indexes of reference fields) are partial indexes on `ver` per table
(`where tbl = '<uid>'`), named by a hash of the table uid and the spec. An ordered index holds the keys, `id` and
`coalesce(ended, …)`; a set index and the search index are GIN indexes. One physical index serves the rows of every
branch and revision. An index job builds each with `create index concurrently` and marks it ready in `idx`
([queries.md](queries.md)).

- **One builder per name.** A build holds the lease `index:<name>`, so two builders of one index take turns and the
  second finds it ready. A builder waiting for the lease polls it: a statement that waited would hold a snapshot,
  which `create index concurrently` waits for.
- **Drops.** A revert that removes a table created in its Draft drops that table's indexes after its commit; a purge
  drops the indexes only its branches used after each step's commit; a partial revert, in the call, after its commit.
  Holding the name, a drop first marks the entry not ready, in a transaction that locks it and finds its table still
  without a catalog version; then it drops the index; then it removes the entry, in a transaction that locks it and
  finds the table still gone. A registration that reuses an entry locks it in its own transaction, so a drop either
  sees the table that came back (an import of the same table) and keeps both, or has marked the entry, which the
  registration then finds not ready and builds again (a build rebuilds over any index of its name while the entry is
  not ready), or has removed it, which the registration then makes again. A drop that fails keeps the entry, and its
  retry drops the index. An entry whose index was never built (another relation holds its name) has nothing to drop:
  only the entry goes.
- **Holding a name.** A build and a drop hold the lease of the name under their holder's lease: a job attempt's
  ([jobs.md](jobs.md#workers-leases-and-retries)), or a partial revert's own (`lease`, a `create` option), renewed
  every quarter of it on a connection the call takes before the first drop, waiting at most a quarter of the lease;
  with none, the call fails before any drop. An entry is marked ready, and removed, only by a statement that locks the
  lease row of its name and finds it with its holder; one that does not finds the lease lost. Marking does not check
  the job's lease: what an entry says depends only on its spec, which its name encodes, so a builder that holds the
  name publishes the same entry whichever attempt holds the job. A build that cannot mark its entry drops what it
  built, unless another holder took the name. A renewal that fails, or
  that finds the name with another holder, also cancels the build or the drop: by the protocol's cancel request for
  the work's own connection, sent on a connection of its own, so through a pooler it reaches only that statement.
  Either way the work fails once its statement has stopped: the job's try fails (an index job fails after its tries, a
  revert or a purge is retried), or the call fails. A builder of a job whose attempt lost the job stops waiting for a name. A partial revert that fails
  so has committed its revert; the indexes it did not drop and their entries stay, for an operator to drop
  ([OPERATIONS.md](../OPERATIONS.md#retention)).
- **A killed build** leaves an invalid index; the next build drops it first, as it drops any index of its name. A build
  that ends without a valid index (another relation holds the name), or that finds an index of its name that is not
  one of ours (another table's, or a unique one), drops nothing of it: it is retried, then fails its job, and the index
  shows `failed`.
- **Limits of the name lease** (a physical name per build, a follow-up required before rc, removes them). Every drop of
  an index (a build's of what stands on its name, a build's of what it could not mark, an orphan drop's) re-reads the
  lease of the name just before. That narrows, and does not close, the window in which a holder that paused lets its
  lease lapse and another takes the name: the paused one may still drop the new holder's index after that one marked
  its entry ready, leaving a ready entry without an index (reads that would use it are slower, not wrong; no build runs
  for a ready entry), or create its index after its entry was removed, leaving an index without an entry, which no
  registry scan finds.
- **A table restored after its entry was unmarked** keeps that entry, not ready, when its schema no longer declares the
  index (one `ensureIndex` made, say): no build is queued for it. Readers ignore an entry that is not ready, so it only
  takes space; reconciling such entries on a restore is a follow-up.
- **Statistics.** A partial index gives the planner no statistics on its expressions, so a build also creates a
  statistics object on each expression it compares; the next `analyze` fills it.

## One PostgreSQL schema

- `init` creates the schema `revisium` and its tables when they are missing, and stamps `format` with the engine's
  storage format. Engine tables in another format are refused (`unsupported`); nothing is converted or dropped. What
  happens between engine versions: [OPERATIONS.md](../OPERATIONS.md#engine-versions).
- Plugins and the audit module that own tables create them in the same schema, each with its own stamp in `format`.
  `init` runs an owner's upgrade steps from an older stamp; a newer stamp, or one with no steps, is `unsupported`.
- Each transaction sets `search_path` with `set local`, so a transaction-mode pooler can hand it to any session.
- All projects share the same tables. No PostgreSQL extension is used.

## What grows

- `ver`: one full copy of a row's data for each committed change of it. Edits inside one Draft do not add versions.
- A schema change adds a catalog version; its migration log grows with every step. A migration reads every row of the
  table and writes a new version of each row it changes.
- `rev`: one row per commit. `lineage`: one row per ancestor of each branch. `merged`: one row per source point.
- `request`: every call with a request id, until `forgetRequests(before)`.
- `job`: a branch keeps its last 100 finished jobs (and every job a stored request names).
- `touch`: one row per write transaction of the current Draft, folded into one every 1,024th; removed by the commit.
- The seal updates every superseded version once, which leaves dead tuples for autovacuum.

## How space is reclaimed

- **Squash** removes revisions and the versions only they showed ([revisions.md](revisions.md#squash),
  [RETENTION.md](../RETENTION.md)).
- **Full revert**: the `revert` job deletes the Draft's versions. **Partial revert** deletes the selected ones.
- **Cancel or failure of a job** deletes the rows it wrote at its generation.
- **Purge** of a branch or project deletes everything it wrote, and the physical indexes only it used.
- Deleted rows become dead tuples; PostgreSQL's autovacuum makes the space reusable
  ([OPERATIONS.md](../OPERATIONS.md#memory-and-disk)). Kept until purge: the newest version of every row, including
  the removal version of a removed row.

## Guarantees

- A committed version's data never changes. A commit copies no version.
- A Draft holds at most one version per row, and no version lies above its branch's Draft number, except those a
  running job stages in its generation until its switch or clean.
- At a Draft or a Head, no two visible rows of a table hold one id.
- No version ends above its branch's Head; once no seal is unfinished, every version ends at the next version of its
  row by the same branch up to Head.
- A branch sees itself, and no ancestor cut above that branch's Head; a fork is cut at its fork point.
- Reads give the same rows whether the seal has run or not.

## Limits

- The sequence holds about 2.1 billion blocks per database. Each new Draft (a commit, a new project, a fork) and each
  job generation takes one. Running out is not checked.
- The partial commits and full reverts of one Draft use the 2^32 − 1 numbers below it in its block. Running out is not
  checked.
- Reads after a large commit are slower until its seal has run. The seal of a whole rewritten 1M-row table takes
  minutes (measured numbers: [OPERATIONS.md](../OPERATIONS.md#measured-scale)). An engine created with
  `worker: false` seals nothing: some instance must run a worker.
- A commit message has a size cap ([Limits](../API.md#limits); over it `invalid_data`).
- Text keys of declared indexes hold the first characters of a value ([Limits](../API.md#limits)). Row ids sort in code point order.
- `ver.branch` has no foreign key.
