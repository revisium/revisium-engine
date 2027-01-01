# Retention

History grows with every commit. Retention removes old revisions of a branch, by a policy or on request: a squash.
Nothing is ever removed unless a host call or a configured policy asks. A removed revision can no longer be opened
(`not_found`) and its number is never reused; every kept revision, the Head and the Draft read exactly as before.

Back to [How the engine works](ARCHITECTURE.md). How a squash deletes versions:
[revisions.md](architecture/revisions.md#squash). Methods and refusals:
[API reference §16](API.md#16-retention).

## Example: a squash with a pin and a fork

```ts
import { create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!);
await engine.init();
await engine.createProject('shop'); // r1: the built-ins revision
const shop = await engine.project('shop');
await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['price'],
  properties: { price: { type: 'number' } },
});
const revs: string[] = [];
for (const price of [10, 20, 30, 40, 50]) {
  await shop.put('main', 'products', 'lamp', { price });
  revs.push((await shop.commit('main')).rev);
}
const [r2, r3, r4] = revs;                  // r2 … r6; r6 is Head
await shop.pin(r2, 'launch');
await shop.fork('staging', { rev: r4 });

await shop.squash('main', { policy: { keepLast: 2 }, dry: true });
// result: r1 keep [], r2 ['pin:launch'], r3 [], r4 ['fork:staging'], r5 ['last'], r6 ['head', 'last']
await shop.squash('main', { policy: { keepLast: 2 } }); // result: { removed: [r1, r3] }
await shop.get({ rev: r3 }, 'products', 'lamp');        // refused: not_found
await shop.get({ rev: r4 }, 'products', 'lamp');        // data { price: 30 }, as before

await shop.setRetention({ keepLast: 3, keepDaily: 7 }); // from now on, after every commit
```

## A policy

A project, or one branch, can have a retention policy. After each commit the engine removes, in the background, the
revisions the policy no longer keeps.

```ts
await shop.setRetention({ keepLast: 3, keepDaily: 3 });                                  // the whole project
await shop.setRetention({ keepLast: 50, keepMonthly: 12, keepFirst: 1 }, { branch: 'main' }); // one branch, replacing the project's
await shop.setRetention('off', { branch: 'archive' });                                   // this branch keeps everything
await shop.setRetention(null, { branch: 'archive' });                                    // back to the project's policy
await shop.retention('main');                                                            // the policy in force, or null
```

| Rule | Keeps |
|---|---|
| `keepLast: N` | the newest N revisions |
| `keepFirst: N` | the oldest N revisions (1 = the starting state) |
| `keepWithin: '30d'` | everything from the last 30 days (also hours: `'36h'`), counted back from the newest revision |
| `keepHourly`, `keepDaily`, `keepWeekly`, `keepMonthly`, `keepYearly: N` | the newest revision of each of the last N hours, days, weeks, months or years that have one (UTC; weeks start on Monday) |

A revision stays when **any** rule keeps it, as in the backup tools restic and borg. Counts are positive integers; an
empty policy `{}` or an unknown rule is `unsupported`.

Always kept, whatever the policy says:
- the Head of the branch;
- a **pinned** revision (`pin(rev, 'spring-launch')`);
- a revision another branch was **forked from**, also of a soft-deleted branch, until it is purged;
- every revision a **merge took from**, until either branch is purged.

## A policy, worked through

Policy `{ keepLast: 3, keepDaily: 3 }` on `main`. r1 is pinned as `launch`; `staging` was forked from r4.

| Revision | Committed | Kept? | Why |
|---|---|---|---|
| r1 | Mon 09:00 | yes | pinned `launch` |
| r2 | Mon 15:00 | no | |
| r3 | Tue 10:00 | no | |
| r4 | Tue 18:00 | yes | `staging` starts here |
| r5 | Wed 11:00 | yes | the last one of Wednesday (the third of the last three days) |
| r6 | Thu 09:00 | no | |
| r7 | Thu 12:00 | no | |
| r8 | Thu 16:00 | yes | the last one of Thursday; one of the newest three |
| r9 | Fri 10:00 | yes | one of the newest three |
| r10 | Fri 14:00 | yes | Head; the last one of Friday |

```
before:  r1 ─ r2 ─ r3 ─ r4 ─ r5 ─ r6 ─ r7 ─ r8 ─ r9 ─ r10
after:   r1 ─────────── r4 ─ r5 ─────────── r8 ─ r9 ─ r10
         pin            └─ staging
```

What the removal means for the data:
- A product edited in r2 and again in r3: r4 shows the r3 state, as it always did. The r2 state, which only r2 showed,
  is gone.
- The product's `history` now says "changed in r4": the first kept revision that shows the change, with that revision's
  time. The row's own `updatedAt` is untouched.
- Comparing r1 with r4, or r5 with Head, gives the same result as before.
- r2, r3, r6 and r7 answer `not_found`.

## Branches

- `staging` reads `main` as of r4, so r4 stays while `staging` exists. Nothing `main` removes affects `staging`.
- When `staging` merges from `main` at r9, r9 stays too, so the next merge still knows what `staging` already has. Every
  such merge point stays: a branch that merges daily holds one revision per day on `main`.
- When `staging` is deleted **and purged**, r4 and its merge points are released. A branch that is only soft-deleted
  still holds them, because it can be restored.
- A branch holds single revisions (its fork point and the points it merged from), never the cleaning as a whole.
- `staging` has its own history and may have its own policy.

## Pins

`pin(rev, label)` keeps a revision for as long as the pin exists; a new label replaces the old one. `revisions()` shows
`pin`. After `unpin(rev)` the revision goes at the next run, unless a rule keeps it (`keepFirst: 1` would keep r1).

## Seeing it before it happens

```ts
await shop.squash('main', { dry: true });                            // every revision with the reasons it stays
await shop.squash('main', { policy: { keepLast: 5 }, dry: true });   // try a policy without storing it
await shop.squash('main');                                           // run the stored policy now
await shop.squash('main', { before: r7 });                           // drop every unprotected revision older than r7
```

A dry run lists every revision `{ rev, committedAt, keep }`. `keep` holds the reasons it stays: `head`, `pin:<label>`,
`fork:<branch>`, `merge:<branch>`, `after` (from `before` on), `last`, `first`, `within`, `hourly` … `yearly`. A
revision with no reason is one that squash removes, so the list shows which branch holds an old revision. A squash with
no policy in force, no `policy` and no `before` is `invalid_state`. A real run returns `{ removed }`, the removed
revisions, oldest first.

## When it runs and what it costs

- With a policy in force, a commit (also a partial one) queues one background run, taken after a short quiet spell. A
  burst of commits gives one run.
- A commit never waits for it. Draft changes, commits, reverts, merges and migrations of the branch go on while it runs.
  A squash cannot be cancelled.
- Removing is proportional to what changed in the revisions being removed, not to the size of the tables. Choosing
  what to remove ranks every revision of the branch, again for each batch of removals: that part grows with the length
  of the history.
- At least one engine instance must run a worker, or the runs never happen
  ([OPERATIONS.md](OPERATIONS.md#the-worker)).

## Related upkeep

- Soft delete, restore and purge of branches and projects: [projects.md](architecture/projects.md#lifecycle-of-a-project).
  A soft-deleted branch still holds its fork point; a purge releases it.
- Removing a revision frees row versions, never file bytes: a project holds its files until it is purged
  ([the files plugin](../src/extensions/plugins/files/README.md#rules)).
- Request ids are kept until `forgetRequests(before)`; schedule it, for example to keep 30 days
  ([projects.md](architecture/projects.md#request-ids-and-replay)).

## Guarantees

- Head, a pinned revision, a fork point and a merge point are never removed.
- The dry run names every reason a revision stays; the squash removes exactly the others.
- Every kept revision, Head and Draft read as before the squash, version tokens included; a removed one is `not_found`.
- A merge after a squash gives the same result as the same merge without the squash.
- A policy queues one keyed run per branch after commits, none under `'off'`; a squash cannot be cancelled.

## Limits

- **History is coarser** over a removed range, also for branches forked after that range: several edits appear as one
  change.
- **Merges** record the revision they took from. One visible effect: if a row on the target happens to equal an old
  state of the source without having been merged from it, the next merge reports a conflict instead of overwriting it.
- The policy is a setting, not content: it is not versioned, not exported, and a merge never changes another branch's
  policy.
- A removal cannot be undone.
- **A purge's job cannot be polled.** `purgeBranch(branch, { wait: false })` returns a job id, but the job removes
  itself with the branch, and `job` and `waitJob` do not read a deleted branch's jobs. The purge is complete when the
  branch is no longer listed by `branches({ deleted: true })`. For `purgeProject`, poll `projects({ deleted: true })`.
