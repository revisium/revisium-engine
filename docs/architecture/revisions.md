# Revisions and branches

A branch is a line of committed revisions with one Draft on top. A commit turns the Draft, or a selection of it, into
a new revision; a revert drops it. A fork starts a new branch at a revision, a merge brings changes across, and a
squash removes old revisions.

Back to [How the engine works](../ARCHITECTURE.md). How versions and numbers are stored: [storage.md](storage.md).
Methods and refusals: [API reference §3–4](../API.md#3-draft-commit-revert).

## Example timeline

```
main     r1 ── r2 ── r3 ────────── r4 ── r5 ── Draft
                      │                  ▲
staging               └── s1 ────────────┘ merge
```

```ts
import { create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!);
await engine.init();
await engine.createProject('shop'); // r1 = 12884901888, its first revision
const shop = await engine.project('shop');
await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['price'],
  properties: { price: { type: 'number' } },
});
await shop.put('main', 'products', 'lamp', { price: 20 });
await shop.put('main', 'products', 'desk', { price: 40 });
const r2 = await shop.commit('main'); // 17179869184

await shop.put('main', 'products', 'lamp', { price: 25 });
await shop.put('main', 'products', 'chair', { price: 60 });
const r3 = await shop.commit('main', { select: [{ table: 'products', id: 'lamp' }] }); // 17179869185

await shop.fork('staging', { branch: 'main', at: 'head' }); // starts at r3
await shop.revisions('staging'); // { items: [] }: it reads r3's state, but has no revision of its own
await shop.put('staging', 'products', 'desk', { price: 30 });
const s1 = await shop.commit('staging'); // 25769803776, parent r3

const r4 = await shop.commit('main'); // 21474836480: the chair
await shop.merge('main', { branch: 'staging', at: 'head' }); // records the source point s1
const r5 = await shop.commit('main'); // 34359738368

const squashed = await shop.squash('main', { policy: { keepLast: 2 } });
// squashed.result = { removed: ['12884901888', '17179869184'] }: r1 and r2
```

- r3 is a partial commit. Its number lies between r2 and the Draft number 21474836480, which the Draft keeps, with the
  chair still in it.
- The squash keeps r3 because `staging` was forked there (`fork:staging`), and r4 and r5 by `keepLast`.

After the squash, r1 and r2 answer `not_found`. The lamp's state that only r2 showed is gone. r3, r4, r5, Head and the
Draft read as before; r3's `parent` is now null, as no kept revision of `main` lies before it.

## Commit

- Every Draft write locks the branch row `for share`, or `for update` from the start when it checks a version or
  carries `expectDraft`. The commit locks the row exclusively, so no write is in flight.
- It is refused while the branch has an unfinished job that guards the Draft (`job_pending`), while tables wait for a
  recompute a failed job left (`stale`), and when the Draft equals Head (`no_changes`). Index builds, seals, squashes
  and owner upkeep do not hold it back.
- The Draft's changes are net: a row edited and edited back is no change. The check stops at the first real change,
  so it examines every changed candidate only when the edits cancel out.
- Plugins run `beforeCommit`; the files plugin refuses a file not uploaded (`upload_pending`).
- One statement inserts the `rev` row with the message, sets `head` to the Draft number and takes a new Draft number.
  It also ends the Draft's change sets and migration, and queues the branch's seal and, with a policy in force, a
  squash run. No version is copied or moved.
- The Draft has a token, `draft(branch).version`: its number and its committed write transactions. A call made with
  `expectDraft` is `conflict` when the token moved ([writes.md](writes.md)).

## Partial commit and revert

`commit(branch, { select })` publishes a selection: tables, rows or object fields of a row. `revert(branch, { select })`
returns a selection to its Head state. The rest of the Draft stays as it was, version tokens included.

- **Commit.** The revision gets R, the next free number in the Draft's block: R = max(Head, D − 2^32) + 1, so
  Head < R < D. R can exceed Head + 1 when other branches or jobs took blocks after Head: with Head 25769803774 and D
  38654705664, R is 34359738369. The selected versions move from D to R. A selected field gets a new version at R: the
  Head row with that field taken from the Draft; the Draft keeps its full row at D. Head moves to R, and R gets its
  seal like any commit.
- **Revert.** The selected versions are deleted from D. A selected field gets its Head value back in the D version.
- A row built from fields goes through the plugins' `prepare` and must validate; otherwise the whole row is required
  (`incomplete_selection`). Plugins check the result with `checkPartial`; a commit also runs `beforeCommit`.
- **Selection identity.** A table is named by its Draft name, else its Head name; a row by its Draft id, else its Head
  id, so a renamed or removed row is found by its old id. A name or id that is no Draft change is `not_found`.
  A field's `path` is a list of names (`['size', 'width']`); anything else is `invalid_data`, also in a change set and
  a merge's selection.
- Cost: the writes are proportional to the selection. Finding the selection reads the Draft's list of changed versions.

**Takes along.** A name or an id is never held twice where the change lands: Head for a commit, the Draft for a
revert.

| Collision | Commit lands in Head | Revert lands in the Draft |
|---|---|---|
| A selected table's name is held by another table there | that table goes along, whole, and the one holding its name in turn | the same |
| A selected row's id is held by another row there | that row goes along, and so on | refused, `incomplete_selection` names the other row |

Examples: the Draft deleted `t` and created a new `t`; committing `{ table: 't' }` publishes the new `t` with its rows
and the deletion of the old one. The Draft removed `b` and renamed `a` to `b`; committing `{ table: 't', id: 'b' }`
publishes the removal of the old `b` and the rename. The commit's result lists what went along in `along`: tables by
name, then rows `{ table, id }`.

Apart from that the engine never extends a selection. It refuses with `incomplete_selection`, and `subjects` names
what to add, when the result would not stand: on commit a row of a new table without the table; part of a migration; a
field of a new, removed or renamed row; a path into an array; a link to an unpublished row; a schema `$ref` that does
not resolve; a plugin check that fails. A partial revert can drop a row of a new table alone. The full list:
[API reference](../API.md#partial-commit-and-revert).

## Full revert

- Refused while the branch has an unfinished job that guards the Draft (`job_pending`): cancel it first, or wait for a
  recompute, which cannot be cancelled.
- The Draft number becomes D − 1, so every version at D is invisible at once. The Draft's migration, change sets,
  touches and stale tables are dropped. Committed revisions are not touched.
- A `revert` job deletes the versions at D in chunks, then drops the indexes of tables created in the Draft. A drop
  that fails, or a worker that dies in it, is retried: the job ends only after the drop. A call waits for the job
  unless it passes `{ wait: false }`.

## Change sets

A change set is a named selection stored on the branch row (`branch.sets`), by table and row uid, so it follows renames.

- A row belongs to at most one set; adding it to a second is `exists`.
- An item lives while its row differs from Head. A row edited back to Head leaves its set for good, even if it changes
  again later.
- `publishChangeSet` is a partial commit of the live items; `dropChangeSet` with `revert: true` a partial revert. A
  full commit or revert ends every set. Revisions never hold one.

## Fork

- `fork(name, from)` starts a branch at a Head or a revision of any branch of the project. A Draft as `from` is
  refused (`unsupported`).
- It writes one `branch` row (`head` = the fork revision, a new Draft number, `forked_from`) and the lineage: the
  parent's lineage rows cut at the fork revision, plus the branch itself. No version is copied.
- A fresh fork reads its inherited Head, but its `revisions` list is empty. Its first commit names the fork point as
  `parent`. After a squash, a revision's `parent` is the previous kept revision of its branch.
- The fork runs under the project lock, so a squash deciding at the same time either sees the fork point or the fork
  finds the revision gone (`not_found`).
- Neither branch sees the other's later changes. Every revision another branch was forked at is kept by squash.

## Merge points

A merge writes the source's changes into the target's Draft and records the source point it took. The next merge
compares from that point when the merge was whole: [merge.md](merge.md).

- **Retention.** Squash keeps every committed source revision a merge recorded (`merge:<target>`). A merge from a
  Draft holds nothing back until the source commits that Draft. Records go only with a purge of either branch.

## Squash

A squash removes committed revisions of one branch, by the policy in force or on request. The policy rules and an
example are in [RETENTION.md](../RETENTION.md).

- **Deciding.** The keep rule is computed outside any lock. Then, under the project lock and the branch row, the
  candidates are checked again and their `rev` rows deleted. Never removed: Head, a pinned revision, a fork point, a
  merge point, and with `before` every revision from it on.
- **Sweep.** Each run of removed revisions up to the next kept one is walked in chunks of 1,000: rows first, removals
  second. For each version written in the run, the version before it on the branch is deleted when no remaining
  revision lies between the two. The version before a deleted one gets its `ended` moved on.
- A squash touches only the versions of its own branch. Revision numbers are never reused.
- `history` shows a change made in a removed revision under the first kept revision that shows it, with that
  revision's time.
- After each commit with a policy in force, one keyed squash job is queued and taken after a short quiet spell. It is
  maintenance: Draft writes, commits and merges of the branch go on while it runs.

## Guarantees

- A revision, once committed, shows the same rows until a squash removes it; then it is `not_found`.
- Every version below Head is shown by some revision of its branch; the newest version of a row is never deleted.
- A partial commit or revert changes only the selection and what it takes along; the other Draft versions keep their
  data and tokens.
- A commit that equals Head is refused (`no_changes`); nothing is written.
- A fork is cut at its fork point and sees what that point saw; squash keeps every fork point and committed merge
  point.

## Limits

- A branch cannot be forked from a Draft.
- A partial revert never takes a row along; it is refused instead.
- A partial commit reads the Draft's whole change list, so its cost grows with the Draft.
- A squash cannot be undone or cancelled. History over a removed range is coarser: several edits show as one change.
- Merge points are kept until a purge: a branch that merges often holds one source revision per merge.
- Change sets are not versioned and not merged.
