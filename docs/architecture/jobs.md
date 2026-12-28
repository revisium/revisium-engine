# Jobs

A job is work the engine does in the background, in many short transactions, for a call that is too big for one:
a migration, a change of many rows, a recompute, a full revert, an index build, an import, a squash. A job that
changes the Draft builds the new state at a number above it while users keep writing, replays their writes into it, and
then switches the Draft to it at once.

Back to [How the engine works](../ARCHITECTURE.md). How versions and numbers are stored: [storage.md](storage.md).
Methods and refusals: [API reference §10](../API.md#10-jobs).

## Example: a job while users write

```ts
import { create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!); // its worker is on
await engine.init();
await engine.createProject('shop');
const shop = await engine.project('shop');
await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['price'],
  properties: { price: { type: 'number' } },
});
for (let k = 0; k < 10; k++)
  await shop.putMany('main', 'products',
    Array.from({ length: 2000 }, (_, i) => ({ id: `p${k * 2000 + i}`, data: { price: 10 } })));
await shop.commit('main');
const draft = { branch: 'main', at: 'draft' } as const;

const op = await shop.patchMany('main', 'products', { where: {} },
  [{ op: 'replace', path: '/price', value: 12 }], { wait: false });
let info = await shop.job(op.job!);
while (info.phase !== 'scan') info = await shop.job(op.job!); // state 'running', phase 'scan'

await shop.put('main', 'products', 'new', { price: 1 }); // written to the Draft while the job runs
(await shop.get(draft, 'products', 'p1'))!.data; // { price: 10 }: the old Draft until the switch
await shop.commit('main').catch((e) => e.code); // 'job_pending'

info = await shop.waitJob(op.job!); // state 'done', result { rows: 20001 }
(await shop.get(draft, 'products', 'new'))!.data; // { price: 12 }: replayed into the job, patched there
(await shop.get(draft, 'products', 'p1'))!.data; // { price: 12 }

// Cancelled before the switch: the Draft stays as it was.
const op2 = await shop.patchMany('main', 'products', { where: {} },
  [{ op: 'replace', path: '/price', value: 0 }], { wait: false });
(await shop.cancelJob(op2.job!)).state; // 'cancelled' (or 'running' in phase 'clean' until its rows are dropped)
await shop.waitJob(op2.job!).catch((e) => e.code); // 'cancelled'
(await shop.get(draft, 'products', 'p1'))!.data; // { price: 12 }
```

## States

```
queued ──► running: start → scan → switch ──► running: sweep ──► done
  │                 │                 └ the point of no return
  │ cancel          │ cancel, a refusal, 3 failed tries, a dry run's end
  ▼                 ▼
cancelled         running: clean ──► failed | cancelled | done (a dry run)
```

`state` is the public part: `queued`, `running`, `done`, `failed`, `cancelled`. While a job runs, `phase` names its
step, for display only: `start`, `scan`, `sweep`, `clean`, and `step` for the kinds without a generation (below).

## The generation

A Draft job never writes at the Draft number D. Its steps:

- **Start.** It waits for the writers in flight (the fence, below), takes a fresh number G from the sequence, above D,
  and plans its passes. Versions at G are above every Draft reader's number, so no reader sees them.
- **Scan.** Its passes read the Draft's rows of each table in id order, 2,000 rows per step. A `transform` pass copies
  rows into G through one SQL statement (a migration's casts). A `derive` pass sends rows through the kind's change and
  the write path, hooks included (`patchMany`, `removeMany`, `recompute`).
- **Replay.** A trigger records every row written at D while the job scans (`dirty`). After its passes, the job
  replays them into G in chunks of 2,000, through the same change and the write path, until at most 200 wait. When 20
  replays in a row leave no fewer rows waiting, writers outpace it, and the bound becomes 5,000.
- **Switch.** Under the fence, the job replays the last rows. A row that the job cannot take now fails it, naming the
  row; before the switch, a refused row goes back to the queue. Then one statement sets the branch's Draft number to G.
  Every read sees the old Draft or the new one, never a mix. The touches of D are dropped, and G is recorded as
  continuing D, so a row the job did not change keeps its version token.
- **Small jobs.** When G holds at most 1,000 versions and fewer than D, the switch folds G down instead: G's versions
  replace theirs at D and take D's number, and a touch is recorded. The Draft keeps its number; its token still moves.
- **Sweep.** After a switch to G, the rows left at D are folded into G, 1,000 per step: a row with a version at G loses
  its D version, the others are renumbered to G. Then the kind's plugin DDL runs, and the job is `done`.
- **Clean.** A failed, cancelled or dry job deletes its versions at G, 1,000 per step, and ends. A dry job stops at the
  switch and cleans; its result is the preview.

The switch is the point of no return. Before it, the Draft is the old one and a cancel or a failure leaves it as it was.
From the switch on, the Draft holds the job's result: the job always finishes, and an error in the sweep is retried,
never failed. To undo it, revert the Draft.

The Draft token after a job, from a run with 1,500 uncommitted rows:

```ts
(await shop.draft('main')).version; // '17179869184.3'
await shop.patchMany('main', 'products', { where: { id: { lt: 'p0600' } } },
  [{ op: 'replace', path: '/price', value: 1 }]);
(await shop.draft('main')).version; // '17179869184.5': 600 rows, folded down, same number
await shop.patchMany('main', 'products', { where: {} }, [{ op: 'replace', path: '/price', value: 2 }]);
(await shop.draft('main')).version; // '25769803776.0': 1,500 rows, switched to G
```

## The fence

The fence is a lock, not a job. Every Draft write takes the branch's advisory lock shared, then the branch row
`for share`. A job step that needs a still Draft (start, switch, each sweep step, a step kind's first step) takes the
advisory lock exclusively, then the branch row, with a lock timeout of 50 ms (at the switch, 1 s once replays stall).
It waits for the writers in flight; later writers wait behind it. A timeout is retried and not counted as a failure.

## Kinds

| Kind | Started by | Lane | Cancel | Guards the Draft |
|---|---|---|---|---|
| `migrate` | `migrate`, `setSchema`, `patchSchema`, `setDefinition` | Draft | yes | yes |
| `upgrade` | `upgrade` | Draft | yes | yes |
| `patchMany`, `removeMany` | more selected rows than the inline limit ([Limits](../API.md#limits)), or a filter a big table would refuse | Draft | yes | yes |
| `recompute` | a row change with more formula dependants than the call recomputes | Draft | no | yes |
| `import`, `apply` | `import`, `apply` | Draft | yes | yes |
| `revert` | a full revert | Draft | yes, a no-op | yes |
| `purge` | a purge | Draft | no | yes |
| `index` | a declared index to build | apart | no | no |
| `squash` | `squash`, a policy's run after a commit | upkeep | no | no |
| `seal` | every commit | upkeep | no | no |
| `owner` | a module that owns tables (the audit module's `cut`) | upkeep | no | no |

- **Lanes.** Jobs of one branch and one lane run one at a time, in order. Draft jobs and upkeep jobs of a branch run
  side by side. An index job runs in the worker's build lane: it neither waits for nor holds back any other job.
  Limit: a full revert that drops an index waits in its job turn for that index name while a build holds it, so
  until the build ends no other job of that instance's job lane runs.
- **Without a generation.** `squash`, `purge`, `seal` and `owner` are step kinds: one call per transaction until done,
  with phase `step`. A seal or squash step runs 1,000-row chunks for about 200 ms. An index job builds each unready
  index of its table concurrently, outside a transaction, then ends. It ends under its row lock only when no index
  of its table is unready, so a save that registers one meanwhile waits for that lock or joins the job.
- **Seal and squash** are queued in the commit's own statement: the seal at once, a policy's squash after a 200 ms quiet
  spell. Each folds into the one queued job of its key, so a branch has at most one waiting seal.
- **Owner.** A module that owns tables (the audit module) queues upkeep steps of its own, keyed `<owner>-<step>`. The
  audit module queues `cut` after a commit, at most once an hour per engine instance. The seal and owner jobs are not
  listed by `jobs`.
- **Keys.** A keyed job (an index build, a table's recompute) waits for 200 ms without another enqueue of its key, at
  most 30 s after it was queued. A burst of changes folds into one job.
- **A full revert** is a job created in phase `clean`: its versions at D are deleted in chunks after the Draft number
  has become D − 1 (see [revisions.md](revisions.md#full-revert)).

## What an unfinished job refuses

A guarding job refuses, with `job_pending`: commit (also partial), full and partial revert, publishing a change set or
dropping one with `revert`, merge into the Draft or from it, renaming or deleting a table, creating or deleting a definition, and
deleting or restoring the branch. Catalog changes are not replayed into a job, so they wait.

- Row writes (`put`, `patch`, `rename`, `remove`, `batch`, `copy`) and `createTable` go on and are replayed.
- While an `import` or `apply` is unfinished, every Draft change is `job_pending`.
- A migration or document save is `job_pending` while a `patchMany` or `removeMany` is queued or running; those two
  are `job_pending` while a migration is. A dry save changes no Draft and is not refused: its job waits its turn.
- `migrate` is `job_pending` while a migration job is queued or running, and `migration_pending` once the Draft holds
  a migration.
- A `recompute` that fails for good leaves its tables stale: commit and publishing a change set are `stale` until a
  recompute succeeds or the Draft is fully reverted.

An index build, a squash, a seal and owner upkeep refuse nothing: commit and revert proceed while they run.

## Workers, leases and retries

- Every engine instance runs a worker unless created with `{ worker: false }`; `workerUrl` gives it a pool of its own.
  Instances share one queue in the database, and all job state is in the job row.
- A worker has two lanes, each running one attempt at a time. The job lane runs one step of one job per turn and
  alternates Draft and upkeep jobs; the build lane runs index jobs, one build at a time per instance (the lease of the
  index name orders builders across instances). With nothing to do, a lane waits 250 ms.
- An attempt takes two connections before it claims a job, waiting at most a quarter of the lease for both: one for
  the claim, the step, a failure and the work after the step's commit, one for the renewals; with either missing it
  gives back the other, the lane's turn ends and the job waits for the next one. A worker with both lanes busy holds
  four.
- `close()` lets the job lane end its step. An index build may end within the close's `timeout` (default: the lease);
  then its attempt stops, wherever it is (waiting for the name, or in its build): it sends no further statement, its
  statement in flight is cancelled, and a cancel not answered within a quarter of the lease closes its connection.
  A failure the stop caused (a statement refused, cancelled, or cut by the closed connection) undoes its claim (the
  try charged for it, and the start of a job it began): the job waits for any worker, `queued`, as before it. Any
  other failure counts as a failed try.
- An attempt holds a lease on its job (`lease`, default in [Limits](../API.md#limits)), renewed every quarter of it. The
  claim locks the job row before the lease, as a step does, and skips a job whose row a step holds. Expiry only
  permits a takeover: a lapsed lease may be taken by another worker's claim, and until one takes it, the step that
  outlived it renews it at its commit and commits. A change of holder is what forces a rollback: the commit of a step
  whose job has another holder rolls back. After one renewal that fails, or that finds the job with another holder,
  the attempt renews its lease no more: the lease lapses unless the step's commit renews it, and the attempt ends with
  that error after its step. What an attempt writes after its step's commit or for a failure (an index job's or a
  sweep's end, the failure and its retry, the tries cleared after drops) is written in a transaction that locks the
  job row, then the lease row, and finds the lease with the attempt and not lapsed; one that does not writes nothing:
  the try is lost, and the attempt that holds the job records its own. When a process dies, its lease lapses and
  another worker takes the job from its last saved cursor.
- A refusal (an engine error, such as `cast_failed`) fails the job at once, and it cleans its rows. Any other error is
  retried and fails the job after its tries ([Limits](../API.md#limits)). A try is charged before the step, so a step that kills the process counts
  too. A lock timeout resets the count.
- A step kind (`squash`, `purge`, `seal`, `owner`), a switched job (phase `sweep`) and a job that cleans its rows
  (phase `clean`, a full revert too) are never failed: every error, a refusal too, is retried until a step passes.
  Maintenance must finish.
- A retry waits longer per failed try in a row, up to a cap ([Limits](../API.md#limits)).
- While a job is retried, its `JobInfo` carries `retry: { count, error }`: the tries that failed in a row and the last
  one's error (`internal` for an error that is not a refusal). A step that passes clears it; a step that leaves index
  drops after its commit (a purge's, a revert's) passes only once they succeed, so a drop that keeps failing counts
  and shows.
  An operator sees a job that is stuck by a growing `count`:

```ts
const squash = await shop.squash('main', { wait: false });
(await shop.job(squash.job!)).retry; // { count: 4, error: { code: 'internal', message: 'could not extend file', subjects: [] } }
```
- A step that leaves its job unfinished commits without waiting for the disk flush: a server crash can lose a tail of
  such steps, which are redone from the cursor before them. The step that ends a job waits for the flush.

## Callers

- A call that starts a job waits for its end by default and returns its operation `{ job, done, result? }`. With
  `{ wait: false }` it returns `{ job, done: false }` at once; `waitJob(id)` waits later, and throws the job's error
  or `cancelled`.
- `pending` lists the other jobs a call started, such as index builds or a recompute, by id.
- `cancelJob(id)` is best effort: a queued job is `cancelled` at once, a scanning one cleans its rows first. From the
  switch on, or once ended, it finishes as it would. `recompute`, `index`, `squash` and `purge` are `unsupported`.
- `jobs(branch)` lists unfinished jobs, oldest first; `{ finished: true }` the finished ones. A branch keeps its last
  100 finished jobs, and every job a stored request result names. A job id is found only in its own project.

## Guarantees

- A reader of the Draft sees all of a job's result or none of it: the switch is one statement.
- A job that ends `failed` or `cancelled` leaves the Draft as it was before the job.
- A job switches only after every row written at D meanwhile is replayed into it; a row it cannot take fails it.
- A switched job always finishes; it is never failed or cancelled.
- While a guarding job is unfinished, commit, revert and merge are refused with `job_pending`.
- At most one attempt runs a job at a time; a step commits only under its lease.
- A job that is retried waits a capped time between tries ([Limits](../API.md#limits)) and shows its failed tries and last error.

## Limits

- One Draft job runs at a time per branch; others queue behind it.
- A `recompute`, an index build, a squash, a purge, a seal and an owner's upkeep cannot be cancelled (`unsupported`).
- A switched job cannot be stopped: revert the Draft to undo it.
- Writers faster than the replay delay the switch; after 20 stalled replays the switch takes up to 5,000 rows under
  the fence, blocking writers for that time.
- A `removeMany` job judges a row written at D while it runs when it replays it: a row the job has not reached yet, or
  a new referrer of a row it removed already. The job may then refuse with another code or subject than one removal in
  the call would (`too_large` before `in_use`, or `dangling_ref`); nothing is committed, and the caller retries.
- Catalog changes (table rename and delete, definitions) wait for the job.
- With every worker off, a job stays queued and a waiting call never returns.
- A job past the point where it can fail (a step kind, a sweep, a cleanup) that fails on every try is retried without
  end, once a minute: watch `retry.count`.
