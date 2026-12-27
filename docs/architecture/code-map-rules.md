# Revisium engine — code map: how the base works

The rules the base's files follow together, for people who work on the engine.

Code map pages: [the base](code-map.md), [how the base works](code-map-rules.md),
[plugins, schema builder, audit, tests](code-map-plugins.md).

## The base

- Every Draft change is one transaction whose first statement locks the branch row `for share`. Migrate, commit and
  revert take it exclusively, so a write that waited sees the migrated schema and rows in its next statements. This
  avoids the READ COMMITTED trap without a shape check and retry loop.
- A migration claims the Draft with the flag `branch.migrated`. It is a column, not a marker row, so `diff` never shows
  it. It belongs to the logical Draft, so a later job switch keeps it. Commit and revert clear it.
- Migration paths may hold `'*'` (every element of an array), nested too: the op becomes a `jsonb_agg` over
  `jsonb_array_elements` of that array, in the same generated SQL; the cast pre-check becomes an `exists` over the
  elements. Move stays inside one element.
- `ended` is a readers' hint for committed history only: no Draft write path (put, job, switch, fold, revert, partial
  revert, apply) writes it, so a revert never undoes it. Every read, Draft reads too, skips by it (`liveAt`) and lets
  `visible()` decide. Every commit statement queues a keyed `seal` job (with the
  retention run: one insert, seal first; it coalesces while new, so a branch has at most one waiting seal, and its
  take-out waits for the writers in flight). The seal walks the versions written in (`sealed.upto`, Head] in chunks of
  1,000, as many as fit in about 200 ms a step, and ends the version before each; then `sealed.upto` = that Head. The
  mark is a table of its own, so the seal never locks the branch row writers lock. Invariants: no version ends above
  its branch's Head; once the seal is idle, every version with a next one up to Head ends there.
  Until then a read pays one `visible()` probe per superseded version. An engine
  with `worker: false` never seals (correct, slower reads), so some process must run a worker.
- Optional version check: reads and row writes return `version` = `seq.md5(uid, id, data).digest(shown reference ids)`
  (seq alone would not change between two writes in one Draft; a target's rename moves the referrer's token). A write
  with `expect` locks the branch row `for update` (waits for and blocks other writers), compares, then writes; refusal
  `conflict`.
- Tables are rows of the catalog table, `data = { schema }`; schema changes are Draft versions like rows. Definitions are
  catalog rows too (id `project:<name>`). A schema keeps `$ref` as written and is resolved at the read point
  (definitions and built-ins there, catalog rows; a new project's first revision holds the built-ins) for validation and
  for every hook. A definition op is placed at every ref place of every table (`refPaths`) and runs through the same
  jsonb transform; the definition and those tables go into `migrated_tables`, so a partial commit takes them whole.
- `diff` returns table names and row ids, looked up at `to`, else at `from`.

**Partial commit and revert** (`partial.ts`). `seq` steps by 2^32, so every Draft number D has free numbers below it. A
partial commit takes the next one (R = greatest(head, D − step) + 1) and moves the selected versions from D to R; a
selected field gets a merged version at R (the seal ends what they supersede). The rest of the Draft is not touched. The
base refuses what it knows (a new table, part of a migration, a field of a new, removed or renamed row, a path into an
array); `checkPartial` lets plugins refuse the result. Refusal `incomplete_selection`, `subjects` = selections to add.

**Change sets** (`changesets.ts`). The sets of a Draft are the column `branch.sets` = `{ name: [{ t, u?, path? }] }` by
table and row uid. They are not versioned: a full commit or revert clears them, so no revision holds one; only the Draft
point shows them. Publish and drop pass the set's live items to `partial` as they are; after every partial commit or
revert and every merge, each set keeps only its live items.

**History** (`operations/changes/store/history.ts`). The versions of one uid (a row, or the table's catalog row) whose branch is in the
lineage of the point and whose seq is within that ancestor's cut, each with the one before it (`lead`); a version equal
to the one before is skipped. Kind, rename and changed fields come from that pair; time and Draft come from `rev`. No
storage of its own.

**Worker turn.** The pick reads unfinished jobs through their partial index; Draft jobs and upkeep (seal, squash) are two
lanes that take turns. A job transaction that leaves its job unfinished (a try's charge, a step) commits with
`synchronous_commit` off: its rows and cursor commit together, so a server crash loses only a tail of steps, redone from
the cursor. The transaction that ends a job, and every user transaction, waits for the flush.

**Jobs** (`jobs/`). A job takes G = nextval > the Draft number D under a short fence and writes the new state of its
tables there in chunks of 2,000, each its own transaction; Draft readers do not see G. Writes users make at D meanwhile
are recorded by the `mark_dirty` trigger and replayed through the whole pipeline at G. When few are left, the switch
(`branch.draft = G`, under the fence) makes G the Draft at once, then the sweep folds the rows left at D into G in
chunks. A small job in a larger Draft (G ≤ 1,000 rows and fewer than D) folds down instead, in the switch transaction:
its rows replace their versions at D and take D's number, the Draft keeps its number and gets a touch (its stamp moves),
and the sweep has nothing to do.
- Progress: `total` is the rows it expects to read (the planner count of each table's versions × the share a
  5,000-version sample in uid order shows at the Draft and matches; an import counts its lines; a revert counts its
  rows) and `eta` is seconds at the rate so far, in `job()`. Sweep and clean count their rows in `scanned`.
- Cancel and failure delete the job's rows (clean).
- A full revert after a switch is O(1): the Draft number steps below everything the Draft and its jobs wrote, and a
  revert job deletes those rows.
- Reads run in one repeatable-read snapshot. A migration that changes rows is always a job; with `wait` (the default)
  the call returns its result as a direct call would.

**References** (`data/refs/`). A link stores the target's uid (a pair: table uid and row uid), so a rename of the
target writes one version. Client writes are encoded once (`writeAuthored`, also `put`/`putMany` and a bulk value); rows
from the store, merges, jobs and partial moves are never encoded. Reads project uids to the ids at the reader's point
(one name lookup per page) and append a digest of the shown ids to `version`. A migration converts per field: a field
becoming a link is encoded in SQL (`operations/migrations/store/transform/`), one losing it is decoded to the ids of that moment. A link
filter is compiled to uids; a sort by a link walks the target table in id order and probes each target's referrers
through the value index (a target with none costs one probe).

**Row API** (`rows.ts`). `patch` applies the operations to the stored row (links as uids, so a rename between read and
patch changes nothing) after `plan` refused what a patch must not touch and encoded every value once; the result is
written as a put of it. `patchMany`/`removeMany` select rows under the exclusive lock (ids → uids, or the filter probed
through the query path). Up to `BULK` rows ([Limits](../API.md#limits)) are changed in the call through `replace`, more by a job of that kind that keeps
the filter (or the uids) and replays dirty rows (own ones patched again, dependants only recomputed). Removals are
staged before any is verified, so policies see the final set.
- `copy` writes the source data under a new id as a `restore` (files keep their state).
- `count` is `query`'s condition as `count(*)`, with the visibility rule written into the statement; `upTo` stops at
  upTo + 1 rows (a footer's "10,000+").
- `batch` is `writeAuthored` of the puts, then `replace` of the removals, in one transaction.

**Retention** (`retention.ts`, `store/retention.ts`). A deleted branch or project has a `deleted` time (a project's
delete stamps its live branches with the same time), checked where a name or a revision id is resolved and in the
branch lock, nowhere in a reader.
- A squash deletes revisions and the versions no kept revision shows (kept: some kept revision c with seq ≤ c < ended),
  never the newest version of a row, and hands `ended` over to the next version left.
- The keep rule is evaluated outside any lock; then up to 1,000 candidates are re-checked and removed under the project
  lock and the branch row. Each run of removed revisions (lo, hi] is swept from after lo (the versions written at lo
  are not walked) in chunks of 1,000 in two passes: rows by (seq, tbl, id), tombstones by (seq, uid).
- Merge records (`merged`: target, source, point) are written by every merge and protect their point; a merge credits a
  row from the source rows at the recorded points instead of the source's whole history.
- With a policy in force the commit statement itself queues one keyed `squash` job (no added statement). `squash` and
  `seal` are maintenance like `index`: no guard sees them, `jobs()` does not list a seal, and they wait only for earlier
  squashes and seals of their branch.
- Purge is a job of the subtree root: versions in chunks, orphan indexes dropped after the step's commit, then the rest
  in one statement; the files plugin then releases a purged project's file holds into `freed`.

**Merge** (`merge.ts`). Base = the newest revision both sides see, or a newer source point of a whole merge the target
holds ([the base](merge.md#the-base)). The source's changes since it (the diff query) are compared per uid with the
target Draft and written as ordinary Draft writes through every hook. Change sets are not merged.

**Schema node tree** (`schema-model/tree.ts`). Every walk over a schema uses `nodes`: plugin `fields`, refs, ref places,
document ids, and the refusal below. Paths are segments inside (`'*'` = array element / dictionary value), formatted
`a[].b` for plugins. A table's tree (resolved schema, nodes, validator) is built once per catalog row version (plus the
definition versions when it uses one) and cached (bounded, oldest dropped, [Limits](../API.md#limits)); hooks get it on `Table` and events. A plugin
keyword inside a union arm or a dictionary value is refused (`unsupported`) when the tree is built: no plugin handles
those places. Merge takes a union value as one unit (both sides moving it to other arms = one conflict at the union's
path).
