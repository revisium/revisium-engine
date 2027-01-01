# Revisium engine — operations

How to run the engine inside a host service: what PostgreSQL it needs, how to connect, how jobs run, how to size memory
and disk, what scale it handles, and how to back up and keep history small.

## Node.js

Node.js 24 or later (`engines: node >= 24`); CI runs Node 26 and 24. The package is ESM only.

## PostgreSQL

- **Plain PostgreSQL, no extensions.** The engine uses built-ins only: `jsonb`, GIN and B-tree indexes,
  `jsonb_to_tsvector`, `gen_random_uuid()`, transaction-scoped advisory locks, one PL/pgSQL trigger, expression statistics.
- **Version**: developed and measured on **PostgreSQL 17**. Expression statistics need 14 or later; older versions are
  not supported. Versions 14–16 are expected to work but are not tested.
- **Managed clouds**: any service that offers plain PostgreSQL with PL/pgSQL (Amazon RDS / Aurora PostgreSQL, Google
  Cloud SQL, Azure Database for PostgreSQL, Supabase, Neon, ...). No superuser is needed.
- **Rights**: the engine's role creates its schema on first `init()` (or owns one made for it). At run time it creates
  and drops indexes (`create index concurrently` for declared indexes), creates statistics and runs `analyze` on its
  version table.
- **Placement**: all tables live in one PostgreSQL schema, `revisium`. The name is not configurable yet.

## Setup

- **`init()`** makes the engine's tables if they are missing, with project `default`, and stamps the storage format.
  If the tables are there in this engine's format it changes nothing. Call it on every start; it is safe beside other
  engine instances on the database (one of them makes the tables, the others wait and find them).
- **Storage format**: the table `format` holds one stamp per owner of tables: the engine's own and one for each plugin
  or module with tables of its own. What `init` and the first call do with them: [Engine versions](#engine-versions).
- **`reset()`** drops the schema and makes it again: every row is gone and every handle taken before is void. It is for
  tests; never call it against live data, and only while no other engine instance uses the database.

## Engine versions

What happens when another release of the engine meets a database:

- **The core format.** The engine reads and writes one storage format, stamped as owner `engine` in the table `format`
  (format 10 now). `init` and every call refuse tables in another format, or without the stamp, with `unsupported`;
  nothing is converted or dropped.
- **Plugin and module stamps.** Each plugin or module that owns tables (the files plugin, the audit module) has its own
  stamp. `init` checks every stamp first, then, per owner: no stamp makes its tables; a lower stamp runs its upgrade
  steps and raises the stamp; a higher stamp, an owner with no upgrade step from its stamp, or tables of an owner this
  engine was created without are `unsupported`, and nothing runs. Before its first call an engine checks that the
  stamps equal its own set; until they do (run `init`), every call is `unsupported` and the worker takes no job.
- **Alpha releases.** There is no upgrade step between alpha releases: a database made by one alpha is refused by the
  next. Move the data with `export` and `import`, or make the database again.

## Connections

`create(databaseUrl, plugins, options)` opens one `pg` pool per engine instance. The engine keeps **no session state**,
so it works through any connection pooler, including transaction-mode ones (PgBouncer in transaction mode, Supabase's
port 6543, Neon's pooled endpoint), as well as directly:

- its settings (`search_path`, `jit = off`) are set with `set local` in each transaction, never at connect (no startup
  `options`, which some poolers reject); a statement outside a transaction names its schema;
- advisory locks are transaction-scoped only;
- a job is held by a **lease** (a row with a holder and an expiry, renewed while it runs), not a session lock; an index
  build is held the same way;
- a build or a drop that loses its lease is stopped by the protocol's cancel request for its own connection (the key
  the pooler gave it, not a backend's pid), sent unencrypted on a new connection as `pg` sends one; a pooler or server
  that refuses it leaves the work to end on its own, and what it then writes is refused (the lease is checked there).
  The exchange waits at most a quarter of `lease`; one that does not settle by then is dropped, and the work's
  connection is closed after the work instead of going back to the pool, as the cancel may still land on it; so is
  one whose cancel connection failed after the request was sent;
- set `client_connection_check_interval` (for example `10s`) on the engine's role or database (`alter role … set`,
  `alter database … set`): PostgreSQL does not see a dead client while its statement waits for a lock, so an index
  build of a worker that died goes on, holding its lock on `ver`; with the setting the server ends it within seconds.
  The engine does not set it. Limit: without it, the worker that takes over the job waits behind the dead worker's
  build until that build ends.

Checked: the test suite passes through PgBouncer 1.26 in transaction mode, except two tests skipped there:
- "a build whose lease renewal fails …" (`test/scenarios/index-leases.test.ts`): it fails the renewal by terminating its
  idle backend, which a pooler hides from the client;
- "a partial revert whose lease renewal fails …" (`test/scenarios/indexes.test.ts`): it fails the renewal the same way.

Pool size: one connection per concurrent call, plus four for the worker, two for each of its lanes (jobs, index
builds): one for a job's claim, its step, a failure and the work after the step's commit, and one for its lease
renewal. An attempt takes both before it claims its job, waiting at most a quarter of `lease`; with either missing it
gives back the other, and the job waits for the next turn. A partial revert that drops indexes holds two: the drop's and its lease renewal's, which it waits for at most a
quarter of `lease` and without which it fails before any drop. A terminated backend fails the call that used it, never the process.

Options for the worker's connections:
- `workerUrl`: a connection string for the worker only (its jobs, index builds and leases). Calls use `databaseUrl`. Use it
  to run calls through a pooler and jobs on a direct connection, for example where the pooler limits statement time
  (an index build over a large table takes minutes).
- `lease` (ms, default in [Limits](API.md#limits)): how long a job stays with a worker that stopped renewing it; a
  partial revert's index drop holds a lease of this time too.

## The worker

Jobs (migrations, bulk changes, recomputes, index builds, imports, squash, purge, and the background seal after each
commit) run inside the library:

- Each engine instance runs **one worker** (`create(..., { worker: true })`, the default) with two loops: one for the
  jobs, one for the index builds, one build at a time, so a build that runs for minutes holds back no other job. Each
  loop polls the job table every **250 ms** when idle and works without pause while there is work. A caller that
  waits for a job wakes them at once.
- **Several instances** may point at one database: every worker takes jobs from the same table; a lease makes sure one
  attempt of a job runs at a time, so instances share the queue safely. Jobs of one branch run in order;
  jobs of different branches interleave, and branch jobs and upkeep (seal, squash) take turns.
- An instance with `worker: false` only serves calls. **At least one instance must run a worker**: without one, jobs
  never finish (a waiting call waits forever) and committed versions are never sealed (reads stay correct but slower).
- **Crash safety**: all job state is in the database, except the package an import or apply reads: every instance
  that runs a worker needs the package directory, readable at the same path, until the job ends. A step is one transaction; a crashed process loses at most its
  current step, which another worker redoes from the job's cursor once the dead worker's lease has lapsed (`lease`,
  its default in [Limits](API.md#limits); a heartbeat renews it every quarter of that). A step commits only while its worker still holds the
  lease. A step that keeps failing fails the job after a few
  tries; a refusal fails it at once and cleans its rows.
- **`close()`** stops the worker after its current step and closes the pool. Call it on shutdown. An index build in
  flight gets up to `close({ timeout })` (default: `lease`) to end; then it is cancelled by the protocol's cancel
  request, and its job waits for any worker without a try counted. Give the process at least that long to stop.
- Serverless databases that scale to zero (Neon) are kept awake by the 250 ms poll; the worker does not back off when
  idle yet.
- `reset()` must not run while other engine instances use the database; `init()` may.

## Memory and disk

All rows of all projects live in one version table (`ver`) with its indexes. Speed depends on how much of it fits in
memory.

- **`shared_buffers` sized to the working set**: the version table and its indexes for the hot tables. Measured: a
  1M-row table with history is about 1 GB on disk.
- **SSD.** The measurements below are on rotational disks; jobs over whole 1M-row tables were I/O-bound (60–90 % of the
  time in reads).
- **First reads after a whole-table rewrite.** A migration, import or apply that rewrites a whole table leaves the
  superseded versions dead once the background seal has run. Until autovacuum has passed over `ver`, the first queries
  over that table visit each dead entry once. When `ver` fits in memory this is cheap (100k rows: 92 ms first read vs
  58 ms steady). When it does not, the first reads can take minutes (1M rows over 1 GB of buffers: 138 s, then 55 s,
  then 53 ms). Size buffers to the working set and tune autovacuum on `ver`:
  ```sql
  alter table ver set (autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 50000,
                       autovacuum_vacuum_cost_delay = 0);
  ```
- **Commit right after a big job.** A 1M-row job writes about 2 GB of WAL and starts a checkpoint; a commit just after
  it can wait 1–3 s for its WAL flush behind that checkpoint (at 100k: 12–35 ms). Spread checkpoints
  (`checkpoint_completion_target`, a larger `max_wal_size`) and use SSD.
- Statistics: the engine runs `analyze` on `ver` after large writes; keep autovacuum on.

## Measured scale

PostgreSQL 17, `shared_buffers` 1 GB, rotational disks, one table of the given size, warm cache, medians.

| Operation | 10k rows | 100k rows | 1M rows |
|---|---|---|---|
| get a row (Head) | 3.5 ms | 3.3 ms | 3.3 ms |
| query by index, page 1 / page 101 | 6.5 / 6.5 ms | 7.4 / 7.3 ms | 5.7 / 6.1 ms |
| count with `upTo: 10000` | 31 ms | 37 ms | 49 ms |
| count all rows (exact) | 29 ms | 296 ms | 3.6 s |
| put an existing row | 16.7 ms | 16.7 ms | 17.0 ms |
| commit of 10 changes | 16 ms | 17 ms | 17 ms |
| putMany 1,000 rows | 142 ms | 160 ms | 199–455 ms |
| partial commit of 10 rows | 92 ms | 92 ms | 95 ms |
| revert of a 100k-row Draft | 0.12 s (10k) | 1.0 s | 1.0–1.5 s |
| migration: add a field (job) | 1.9 s | 22 s | 215 s |
| migration: rename a field (job) | 3.2 s | 19 s | 386 s |
| full revert after that rename | 0.29 s | 1.2 s | 16 s |
| compare after a rename, first page | 0.54 s | 0.31 s | 0.26 s |
| export Head | 1.0 s | 5.2 s | 42 s |
| import (job) | 2.2 s | 42 s | 250 s |
| apply a 1 % release (job) | 4.8 s | 37 s | 21 min (I/O-bound) |
| squash keeping 10 of 1,011 revisions | 0.45 s | 0.92 s | 6.1 s |

Reads and single writes are flat in the table size. Whole-table jobs are linear in the rows they touch. Ten writers on
one branch reach about 310 puts/s (bound by WAL flushes). `createProject` stays at about 13 ms with 1,000 projects.

Known limits: the background seal of a whole rewritten 1M-row table takes minutes; `diff` is unpaged (use `compare`);
apply at 1M is slow (staged in the version table).

## Backups

- **Database backups** are ordinary PostgreSQL backups (`pg_dump` of the engine's schema, or physical backups and
  point-in-time recovery). Everything the engine knows, including jobs and request ids, is in that schema. File bytes are
  the host's: back them up with the host's storage. A running import or apply also reads its package directory.
- **Logical copies of a project**: `export(at, dir)` writes one committed revision as a checksummed package; `import`
  restores it into an empty project, `apply` delivers it to a project with content. A package holds file descriptions;
  the bytes travel separately (the host fetches them and calls `upload`).

## Retention

History grows with every commit. Space comes back only when revisions are removed.

- Off by default: nothing is removed unless the host calls `squash`, deletes and purges branches or projects, or sets a
  policy with `setRetention`.
- With a policy, each commit queues one background squash after a short quiet spell; a commit never waits for it.
- Pins, fork points and merge sources are always kept.
- Deleted branches and projects are soft-deleted first; `purgeBranch` / `purgeProject` remove their data.
- Files: when no project holds a file key any more, `freed()` lists it; the host deletes the bytes, then calls
  `forgetFreed(keys)`.
- Request ids are kept until `forgetRequests(before)`; schedule it (for example, keep 30 days).
- A partial revert whose index drop failed (its call failed after its revert committed) leaves the indexes of the
  tables it removed, with their registry entries; nothing later drops them. Drop them with every engine on the
  database closed (no calls, no workers): an import may restore a table meanwhile and use its indexes again. List the
  candidates; for each one, check that it is still one, drop its index (`drop index concurrently` runs outside a
  transaction), then delete its entry:

  ```sql
  select i.name from revisium.idx i where not exists (select from revisium.ver v where v.uid = i.tbl);
  -- for each <name>: one row, or skip it
  select from revisium.idx i where i.name = '<name>' and not exists (select from revisium.ver v where v.uid = i.tbl);
  drop index concurrently if exists revisium.<name>;
  delete from revisium.idx as i where i.name = '<name>' and not exists (select from revisium.ver v where v.uid = i.tbl);
  ```

Policy rules and examples: [RETENTION.md](RETENTION.md), [GUIDE-versions.md](GUIDE-versions.md#retention) and [API reference §16](API.md#16-retention).

## Audit

The audit module (optional, [audit](architecture/audit.md)) keeps its journal in tables of its own in the engine's schema;
`init` makes them. Measured at 1M edits:

- **Write cost.** Below level `edits` a row write sends no extra statement; at `edits`, one more in the same
  transaction. Single writes and bulk writes cost the same as without the module (within the noise of a WAL flush).
- **Disk.** About 200 B per row-writing call (a single `put`) and about 17 B per row of a bulk write (`putMany`, a bulk
  job); about 290 B per event. 1M single puts make about 200 MB of edits.
- **Reads.** `blame` 1.3× a `get`, a history page with writers 1.9× the plain page, a `log` page about 3 ms at 1M edits
  and 1M events; `editors` of a 10,000-row Draft about 1 s.
- **Windows.** Edits are kept 90 days by default, events forever (`audit.setKeep`). Commits queue the cut at most once an
  hour; each step deletes up to 10,000 edits and 10,000 events in 0.1–0.9 s (900k edits: 20 s in all). The space is
  reused by later records; `vacuum full` returns it to the disk.
- **Several processes.** `audit.setLevel` changes only the engine instance it is called on: set the level in each
  process's `audit({ level })`. The windows are stored in the database and shared.
