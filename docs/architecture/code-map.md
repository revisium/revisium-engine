# Revisium engine — code map: the base

The code map, for people who work on the engine. Users start with [OVERVIEW.md](../OVERVIEW.md) and
[GUIDE.md](../GUIDE.md). The internal plugin contract is [plugins.md](plugins.md); every method and rule is in
[API.md](../API.md).

One package holds the base and its parts:
- the versioning core: revisions, one Draft per branch, and `ended` on superseded versions;
- JSON Schema per table, validated with ajv;
- one eager migration per Draft, run as a background job, with the `patchMany`, `removeMany` and `recompute` jobs;
- queries through `@revisium/prisma-pg-json`;
- links as a plugin with the kinds `builtin:Link`, `builtin:LinkPair`, `builtin:TableRef` and `builtin:FieldRef`,
  stored as row identities;
- formulas with the kind `builtin:Formula` over `@revisium/formula`, also across rows through links and backlink
  aggregates;
- files, shipping `builtin:File`;
- shared definitions (`$ref: "project:<name>"`) and system fields (`builtin:createdAt`, ...).

A schema writes each use as `{ "$ref", "x-with" }`. The plugin keywords (`x-link`, `x-formula`, ...) exist only in the
nodes those uses resolve to. All tables live in the PostgreSQL schema `revisium`.

Code map pages: [the base](code-map.md), [how the base works](code-map-rules.md),
[plugins, schema builder, audit, tests](code-map-plugins.md).

## Layout of the base

```
src/engine/          the base: create(databaseUrl, plugins) -> Engine; one folder per group (lowest first), one folder per
                     module in it (.dependency-cruiser.cjs); SQL lives in the store/ folder of its module; a module gets
                     its entry (index.ts, re-exports only, the one file other modules then import) when it is
                     refactored, until then other modules import its files; a module's unit tests live in its
                     __tests__/ folder, in the subfolders of the code they test, and are listed below by that code
  foundation/        what knows nothing about versions
    row-data/          pure functions over row data, a leaf; entry index.ts (re-exports only)
      access.ts        row data as object fields: `get`, `set`, `map` ('*' = every array element), `graft`, `changed`
                       (an array, or a place `stop` names, is one value; an absent key is not null), `plain`, `EMPTY`
      paths.ts         path helpers: `under`, `underPattern`, `samePath`, `pointer` (RFC 6901), `pathChecked`, `followOps`
                       (a field path through migration ops)
      patch.ts         `patch`: the one JSON Patch applier (RFC 6902 add, remove, replace, move) on a copy; any other op
                       is unsupported, an op that cannot apply refuses the whole patch
      patch.test.ts, access.test.ts, paths.test.ts
                       unit tests of the applier and the path helpers
    types/             the public types and the one EngineError, no code that runs but the error; entry index.ts
                       (re-exports only; the package root names each public type); one vocabulary under every module,
                       so the types stay here, not with the code that owns them: the handle's interface names them all
      rows.ts          At, Path, Select, Row, ReadRow, Paging, Page, Expect, PutExpect, HostOption
      page.ts          `pageOf`: one page `{ items, next? }` from limit + 1 rows; `readPage`; the default page size
      errors.ts        ErrorCode, EngineError, FIRST_N (the subjects a refusal names at most; not public)
      reads.ts         Query, the search, find, backlink and index types
      writes.ts        what a write returns (Written, WrittenRows, DraftWritten, Pending), Operation, Wait, Dry, RowSet,
                       Batch
      schemas.ts       Op, LogOp, LogEntry, SaveOptions, MigrateResult, SchemaPatch, Built, Named, SchemaInfo
      changes.ts       diff, compare, history, change sets, commit and merge options
      revisions.ts     Revision, BranchInfo, ProjectInfo, a new project's seed, retention and squash
      jobs.ts          JobInfo, JobsOptions, apply's options and result
      calls.ts         Call, Actor, DraftInfo, Hook (the host's admission hook)
      project.ts       Project: the handle of a project, every public method
      engine.ts        Admin, Engine, Plugin
    schema-model/      pure: the schema node tree and the one resolver; entry index.ts (re-exports only)
      types.ts         Node (a position: the raw node, its data path, pointer, owner ref, parent, edge, required), Kid,
                       Refs, Target, Field
      keywords.ts      the dialect's keywords (`x-id`, `x-order`, `x-with`, `x-params`, ...), `isRef`, a built-in's
                       `version`
      children.ts      the one child rule (`kids`), `each`, `atNode` (a pointer that names a node)
      walk.ts          `nodes`: every node in document order, refs followed with `target` (scopes local `#/$defs/`,
                       `project:`, `builtin:`; kinds resolved from the plugins' code; `x-with` binds `x-param` slots),
                       the recursion guard; one file, as the walk and the resolver call each other; `effective`
      documents.ts     copies of a document: kinds expanded (`expanded`), `x-with` rewritten (`rewith`), `x-order` set
                       (`ordered`)
      fields.ts        `typesOf`, the plugin form of a path (`format`, `segments`), `fields(nodes, keyword)`
      written.ts       the written form a save checks: beside a `$ref`, plugin keywords, slots, reserved `$defs` names
      identity.ts      node identity: `identify` (ids adopted by place and kind, `x-order` and `required` follow a
                       rename), `issuedIds`
      inline.ts        `resolve`: the inline view
      bundle.ts        `bundle`: the document with every catalog target it reaches in `$defs`
      places.ts        where a document uses a ref (`refsIn`, `places`, `refPaths`), a definition op placed (`placed`)
      stored-view.ts   x-sys projection (`projected`), the stored view, columns
      refusals.ts      `invalid`: the `invalid_data` refusal of a document
      identity.test.ts, walk.test.ts, chains.test.ts
                       unit tests of the identity rule, the walk over definitions, long chains of refs
    db/                PostgreSQL access: the pool, the plain transaction, savepoints, advisory locks, safe SQL pieces,
                       the schema and its format stamps; entry index.ts (re-exports only)
      types.ts         Point, Scope, Q, Stored, Put: types only
      transaction.ts   the plain transaction (begin, the body, commit or a dry rollback, fresh statistics after a big
                       write, the refusal of a database error), `snapshot` (a read at a point in one snapshot); the
                       catalog of a point read once per transaction (`catalogs`, dropped at a catalog write)
      pg-errors.ts     a database error as a refusal: a name taken (`exists`), two writers of one key (`conflict`), a long
                       commit message (`invalid_data`)
      format.ts        FORMAT, the format stamps checked (`stamps`), the schema made and stamped (`createSchema`)
      pg-errors.test.ts unit test of the refusals
      store/
        tables.sql     format: the stamp of each owner of tables
        schema.ts      the schema: `format`, then the owners' DDL in the order api/create.ts gives it (a table after the
                       tables it references); made by `init`, dropped by `reset`
        stamps.ts      the statements on `format` and an owner's DDL step
        statements.ts  begin with the written-versions count and the settings (`set local`), plain begin, commit,
                       rollback, work on a client in a transaction of its own (`alone`), the replay savepoint
        statistics.ts  the written-versions count, `analyze ver` on stale statistics
        pool.ts        the pool: a statement sent to it runs in a transaction of its own; clients within a bounded wait
        pool.test.ts   unit test of a pair checkout that fails halfway
        backends.ts    `cancelStatement`: the protocol's cancel request for a client's statement, on a connection of its
                       own, within a bound; `refusedOnceAborted` (a client's statements refused once a signal aborts);
                       `closeConnection`; `releaseClient` (discarded when a cancel for it did not settle)
        backends.test.ts unit tests of a cancel a stalled proxy never answers or resets
        point.ts       `point`: a branch or a revision of a project as a point
        locks.ts       writers' advisory locks: the branch key space, then each key in hash order; the project lock, the
                       `init` lock; every advisory lock class
        fragments.ts   SQL pieces chosen by code, never values (`ident`, `keyword`, `constant`, `revNumber`), and the schema
                       the tables live in (`SCHEMA`)
  versioning/        the versioned store
    call-context/      the call in progress: its context, request id, stored result, the Draft's version and the facts a
                       recorder takes; entry index.ts (re-exports only)
      context.ts       Running (the call's context), Upkeep (what the composition root hands every call: the work after
                       a Draft's touch, the queueing of an owner's upkeep step), `noted`, `pending`
      host-admission.ts `guard`: every method of a handle asks the host's hook, then runs in its call's context
      identity.ts      a call's identity: the method and a digest of its arguments, `wait` left out
      copy-arguments.ts `takenAtCall`: an argument as the call takes it when made: a plain object copied one level
      transaction.ts   `writeTransaction`: the write transaction of a call: claim, the body, touches, record (a read
                       takes db's plain `transaction`)
      claim.ts         the request-id claim: the deciding transaction, a replay of the stored result, its refusals
      draft-version.ts the Draft version check (`locked`, `expectDraft`), the version a write returns, the touches
      flush-facts.ts   the facts to the recorder before a commit, with the queue of its upkeep steps; the replay
                       savepoint's facts
      facts.ts         the facts the base notes for the audit recorder, the recorder as a call sees it (`CallRecorder`;
                       the plugin host's `Recorder` extends it)
      store/requests.ts the statements on `request`
      store/touches.ts the statements on `touch`: the count, a touch that folds, the touches a new Draft drops
      store/tables.ts  the module's DDL, read once (`callTables`)
      store/tables.sql request (a call's request id and its stored result, `at` for forgetRequests), touch (a Draft's
                       version = sum of `k`: a row per writer; every 1,024th folds the rows it sees into one)
      identity.test.ts unit test of call identities
      copy-arguments.test.ts unit test of the arguments a call takes
    field-sql/         the SQL expression of a field of row data, one source for an index and the reader it serves;
                       pure, entry index.ts: expressions.ts (Key; `keyExpression`, `setExpression`, `searchExpression`,
                       the text width); paths.ts (the row times and their keys; `keyAt`: the key of a query path typed by
                       the schema; `valuePath`: the plugin path form); unit tests expressions.test.ts, paths.test.ts
    versions/          row versions and what a reader sees: the DDL of `ver`, its statements and the fragments the bulk
                       writes of other modules use (partial commits, generations, imports); entry index.ts (re-exports
                       only)
      constants.ts     FOREVER, CATALOG (the table whose rows are tables), MAX_UID
      rows.ts          rows of a table at a point: `getRow`, `listRows`, the catalog of a point read once per
                       transaction (`catalogRows`, `wrote`), `catalogRowWithLog`; `putRows`, `moveRow` with their facts
                       and refusals (`noRow`, `exists`); unit test rows.test.ts
      store/tables.ts  the module's DDL, read once (`versionTables`)
      store/tables.sql ver (+ note), its indexes (`ver_catalog`, the tombstone pass), visible(), continued, merged
      store/visibility.ts the reader predicates: `liveAt`, `visibleAt`, `inCut`, `lineageJoin`, `uidAmong`, `headOf`,
                       `UP_TO_DRAFT`, `ofTable`, `pointSeen`; the constants as literals the indexes repeat (`FOREVER_SQL`, `CATALOG_SQL`)
      store/tokens.ts  a version's token (`WRITTEN`, `VERSION`) and `continues` (a generation keeps a Draft's tokens)
      store/write-pieces.ts the pieces of every version write: `NOW`, `keptUpdated`, `INSERT_VERSION`, `ON_VERSION_CONFLICT`,
                       `BULK_ON`/`BULK_OFF`
      store/rows.ts    reads of row versions: one row, a page, rows by uid, uids by id, ids taken twice, a lossy number
      store/writes.ts  writes into a Draft: rows put, a row moved or removed, the consented loss of a step (`logLoss`)
      store/changes.ts what differs between two points: the ranges, the comparison of candidates from both sides, the
                       diff, its counts, `hasChanges`, `changedRows`
      store/compare-walk.ts the compare walk in pages: the ranges, the one-sided tables, candidates in index order, a page
      store/merged.ts  the statements on `merged`, as fragments its users run: `unmerged` (the merges of a Draft stop
                       being whole), `wholeMergePoints` and `mergedSourcePoints` (a merge's base and credit),
                       `recordMerge`
      store/visibility-text.ts `seen`: visibility as SQL text for SQL composed as text; unit test
                       visibility-text.test.ts
    branches/          projects, branches, Head and Draft, lineage, revisions; entry index.ts (re-exports only)
      projects.ts      `alive`: a live project, else not_found
      listing.ts       the branch list (`branches`, `branchInfo`), the project list (`projects`); deletedAt once deleted
      locks.ts         `lockDraft` (the `expectDraft` check through call-context), `sourcePoint` (a merge's source held)
      revisions.ts     `revisions` (a branch's revisions, newest first), `revisionOf` (one revision with its next and forks)
      revision-cursor.ts `revisionBefore`: the revision a history or revisions page continues before
      store/tables.ts  the module's DDL, read once (`branchTables`)
      store/tables.sql seq (steps by 2^32), project, branch (+ migrated, migrated_tables, sets; deleted, retention), stale,
                       rev (+ pin), lineage
      store/projects.ts a project with its main and its lineage row in one statement, a live project by name or id,
                       the project list
      store/deletion.ts soft delete and restore of branches and of a project with its branches
      store/branches.ts the project of a branch, the branch list, a fork
      store/pointers.ts the commit statement (the caller adds what it also queues), a partial commit's revision and
                       Head, a job's switch of the Draft pointer, a full revert's pointer and cleanup
      store/migration.ts the Draft's migration (`migrated`, `migrated_tables`), whether a Draft is edited
      store/revisions.ts revisions of a branch, one revision; `isAncestorPoint`: whether a point is an ancestor of
                       another
      store/stale.ts   what a Draft owes: `staleTables`, `owe` (a recompute failed), `settle` (one switched)
      store/locks.ts   the branch row locks: a Draft's (fair: the shared advisory lock first), a writer's, `fence` and
                       how long a job's step waits at it (SHORT, LONG)
  runtime/           what runs work
    jobs/              the job mechanism, no feature imported: the composition root gives the worker the handler of each
                       kind; entry index.ts (re-exports only)
      types.ts         Job, JobRef, Enqueue, Plan, Pass; JobKind (a done job's result), StepKind (a step kind's step);
                       JobHandler (one step in the worker's transaction, the work after its commit), JobHandlers (one per
                       kind, and the handler of a kind this engine does not know)
      kinds.ts         KINDS: the one table of kind traits: lane, step kind, cancellable, guarded, listed; KindName,
                       StepKindName
      states.ts        the unfinished states, the tries before a job fails
      worker.ts        class Worker: two lanes, the jobs (Draft and upkeep taking turns) and the index builds (one at a
                       time); `hold` (reset), stop
      lane.ts          class Lane: a loop of turns, the idle wait, the end of a turn, `hold`, stop (a turn still running
                       after the bound is told to stop)
      stop.ts          `stoppable`: a build attempt's step ended by close: its statements refused, the one in flight
                       cancelled, its connection closed when the cancel is not answered, a failure it caused told
                       apart as `Stopped`; `NEVER`; unit test stop.test.ts
      attempt.ts       one attempt at a job: its two clients (work, renewal) taken within a quarter of the lease, its
                       lease held while it runs, a failure retried or failing the job, a stopped attempt's try given
                       back
      renewal.ts       the heartbeat; `withRenewer` (a client for a lease's renewals, taken within a quarter of it);
                       `whileHeld` (one lease name renewed on that client, the work interrupted and failed once the name
                       is lost)
      fence.ts         `fenced` (a lease row locked and checked in the writer's transaction), `writeHoldingJob` (a write
                       after a step's commit or for a failure, under the job's row and lease), `thenTriesCleared` (the tries and the retry cleared after the drops)
      run-step.ts      one step of a job: the transaction, its call context, the kind's handler, the commit under the
                       lease (the final one synchronous), fresh statistics after a big step
      step-kind-handler.ts
                       the handler of a step kind (retention, an owner's upkeep): one call per transaction until done
      queue.ts         `enqueue`: in the caller's transaction, keyed jobs coalesce
      control.ts       the jobs API of an engine: wait, a call's operation, cancel, a purge's end, the job list, one job
      info.ts          a job as `JobInfo`: its public state and phase, its progress; unit test info.test.ts
      store/queue.ts   a new job, a keyed job's quiet spell, the finished jobs pruned, a full revert's job, a job removed
      store/worker.ts  the picks (lanes from KINDS; the index builds apart), the claim of a try and its undoing (try, start), the
                       job taken and locked, failure and retry, a job saved, a step saved, a job done
      store/views.ts   what callers see: a job's end and kind, cancel, the job rows (`JobRow`), table names
      store/guards.ts  the guard table's reads, the first unfinished job that is not upkeep
      store/literals.ts kinds by trait and the unfinished states as SQL literals
      store/leases.ts  leases of job attempts and index builders: rows with a holder and an expiry, renewed while the holder
                       works
      store/tables.ts  the module's DDL, read once (`jobTables`)
      store/tables.sql job (its unique and partial indexes), lease
    plugin-host/       the plugin contract and the storage plugins and modules own; entry index.ts (re-exports only,
                       Enqueue and JobRef of jobs among them)
      plugin.ts        Plugin (its hooks), PluginBase (what `api` gets), Asset, Kind, ReadEdge, Shown (a stored row a
                       reader gets), ApiOf, RootOf
      context.ts       PluginCtx (what a hook may use), Ctx (the base's: the transaction too), CtxOf, Table
      events.ts        Event (one Draft change: RowsEvent, RowEvent, TableEvent, SchemaEvent), Moved (what a partial
                       commit or revert moved)
      reads.ts         Reads (the typed reads at a point), Found, Ref
      recorder.ts      Recorder (what the `audit` option takes), AuditOf
      storage.ts       Storage (tables a plugin or module owns), Own, Outside (SQL outside any point)
      methods.ts       `methodsOf`: a class instance's methods bound to it, for a handle built with Object.assign; a
                       plain object as it is; unit test methods.test.ts
      owners/upgrade.ts what `init` runs for each owner, every owner checked before any runs; owners of one name refused
      owners/first-use.ts the check before an engine's first call and its worker's first job
      owners/upkeep.ts an owner's upkeep step queued as a keyed job, the job kind `owner` that runs it
    draft-states/      which operation a Draft state admits; entry index.ts (re-exports only)
      operation-table.ts the guard table: one row per public operation → the Draft states that refuse it; Guarded
      states.ts        the Draft states that refuse: an unfinished job, a migration, a change of many rows, stale tables
      check.ts         `admit`, evaluated inside the transaction after the branch lock; `admitted`: lock, then admit;
                       `admittedExclusively`: the same under the exclusive lock
      types.ts         InDraft: a Draft change in a transaction of its own, implemented by the composition root
    generations/       generation G above the Draft while users write; entry index.ts (re-exports only)
      types.ts         Kind (what a kind adds to a generation: also `stagesReplayed` and `drained`, the removals of
                       matching rows a replay staged; `checkPlan`), Row, Copy, Path (what the composition root hands it),
                       Generation, Step
      handler.ts       `generationHandler`: the step of a job's generation by its state
      step.ts          `stepAt`: a step's context at G
      start.ts         start: the fence, G taken, the kind's plan, the rows it expects to read
      advance.ts       the passes in order (the kind's own, transform, drain, derive), then the approach to the switch
      passes.ts        a transform page, a derive page, rows through the kind's change and the write path (`apply`)
      replay.ts        the replay of the rows written at D meanwhile (`drain`), per table under a savepoint; the
                       matching rows it removed handed to the kind
      switch.ts        replays until few rows are left, stalls counted; the switch under the fence, or a fold down
      sweep.ts         the rows left at D folded into G, then the kind's DDL and done
      clean.ts         a failed, cancelled or dry job's rows deleted, a revert's orphan indexes dropped, its end
      cast-failures.ts `castFailed`, the rows that refuse a job (a preview lists them)
      groups.ts        a walked group's next position (`advance`); unit test groups.test.ts
      store/points.ts  a job's Draft D and its generation G as points
      store/copy.ts    a page of Draft rows, or rows written meanwhile, copied into G through a kind's transform (SQL text)
      store/rows.ts    rows at G (a derive page, by uid), the estimate of a job's rows, a removal at a point, the rows a
                       job removed at G, ids freed
      store/fold.ts    G taken, the sweep's fold, the fold down, a clean page, the kept times
      store/dirty.ts   the replay record (`dirty`, `later`)
      store/chunks.ts  a group of revisions walked in chunks: page (the CTE), its size and cursor; the job chunk sizes and a
                       pass's next page (`from`)
      store/tables.ts  the module's DDL, read once (`generationTables`)
      store/tables.sql dirty, the `mark_dirty` trigger on ver
  data/              tables and rows
    tables/            tables and definitions as catalog rows; the compiled schema of a table, cached; entry index.ts
                       (re-exports only)
      names.ts         the one classifier of catalog ids (table, `project:` or `builtin:` definition; `set:` reserved,
                       `host:` listed on request), `noTable` and the table-only checks
      catalog.ts       the catalog at a point (tables, definitions, with the migration logs on request), `writeCatalog`
                       (the one write of catalog rows, hooks the caller's), a table's row, the expected version
      schemas/schemas.ts class Schemas: one Ajv, a validator per resolved schema and a tree per version (each bounded),
                       the built-ins and the checked kinds; a table as plugins see it
      schemas/placement.ts a plugin keyword inside a union arm, a dictionary value or a recursive tree refused
      tables.ts        tables created, renamed, deleted in a Draft; a row schema's root is an object
      definitions.ts   definitions created and deleted in a Draft (a used one refused)
      transaction.ts   the Draft transaction of a catalog change: exclusive when it is checked (`expect`)
      reads.ts         the table names, a schema (also bundled), the definitions and the kinds at a point
      types.ts         Uses (the parts a catalog change takes), CatalogPath (the write path steps it goes through),
                       InBranch, Document
      schemas/schemas.test.ts, schemas/placement.test.ts unit tests of the validator cache and the placement rule
    refs/              references for every plugin (a keyword with `edge: 'value'`, x-link; scalar or pair {table,row};
                       table and field references); entry index.ts (re-exports only)
      edges.ts         class Edges: the edges of a schema tree, compiled once per tree; the one walker; the targets of
                       rows; the pair a path falls in
      addresses.ts     the targets of table and field references (`#tables`, `#fields`), a table's uid, field addresses
      encode.ts        names → uids of authored rows (`encodeNames`), against the batch, then the store
      readable.ts      uids → the ids at the reader's point (`readable`), and their digest in the version
      convert.ts       a migration step's conversion per field: encode, decode, a pair or field reference refused
      backlinks.ts     referrers, counts, references, linksFrom
      repair.ts        `repair`: a row as clear or remove-item leaves it; unit test repair.test.ts
      refusals.ts      `namedRefusal`: a refusal naming tables, rows or fields; a removal's `linkedRefusal` (`in_use`)
                       and `tooManyRepairs` (`too_large`)
      lists.ts         `uniq` (by JSON value, first kept), `seq` (one call after another)
      removal/         the write steps of a removal
        limits.ts      `REPAIRS`, the repair cap; `PAGE`, referrers read at once
        write-repaired.ts `writeRepaired`: each referring row of a removal written once, per table; `heldIn`
        job-removals.ts `refuseOrRepairRemoved`: a job's removed rows checked and repaired as one removal; unit test
                       removal/job-removals.test.ts
        write-job-holders.ts `writeHolders`: the rows a job repairs, each table's read by uid before its write; the
                       uids storage wrote
        decided-events.ts `decide`, `isDecided`: the removal events a job decided, engine state
      hooks/integrity.ts the hooks of references in the write path: `before`, `after`, `prepare` (a moved `of`) and
                       `checkPartial`
      hooks/before.ts  the locks of a change, the rows and the table kept for its `after`
      hooks/after.ts   targets verified and dependants propagated; a removal's repairs; a linked table refused; a
                       renamed table retargeted; a schema's reference nodes checked and its removed fields repaired
      hooks/nodes.ts   the rules of a reference node: its tables, its policy, its `of`, its default
      hooks/removal.ts removal policies on the final set: restrict, clear, remove-item; the repair cap
      hooks/retarget.ts every catalog document's links to a renamed table rewritten
      hooks/targets.ts stored targets absent at the point, `dangling_ref`
      hooks/partial.ts `checkPartial`: what a partial commit or revert leaves broken, as selections to add; unit
                       test hooks/partial.test.ts
      hooks/types.ts   Hooks (the parts and the state `before` keeps), Write, Propagation
    indexes/           declared indexes and the physical indexes on `ver`; entry index.ts (re-exports only)
      entries.ts       Spec, Entry, the search spec; `x-indexes` entries read into specs against a table's node tree,
                       with their refusals; the specs a table schema asks for (reference fields, then entries)
      hooks.ts         the keyword's hooks: where it may sit, entries carried through a save's ops, the normal form
      ddl.ts           the physical name of an index; index, statistics and drop DDL as text; the search expression
      job.ts           `runIndexJob`: every unready index of its table built under the lease of its name, the job ended
                       under its row lock and lease
      ensure.ts        `ensureIndex`
      listing.ts       `indexesOf`: a table's entries and implicit indexes with their states
      store/registry.ts the statements on `idx`: registration with the table's `index` job (its entries locked, tables in uid order),
                       states, builds pending, orphans and their fenced removal
      held.ts          `holdingIndexName`: the lease of an index name taken (the wait ends once the job is lost), held
                       by `whileHeld` on the renewal's client, the work's statement cancelled and failed once the name
                       is lost
      drops.ts         the orphan drops of a job and of a partial revert's call (its own lease, renewed on a reserved
                       client), each held under its name
      store/physical.ts the physical index: the build (over any index of its name), the orphan drop (the entry unmarked first, removed last),
                       the entry marked ready or removed only while the lease holds the name
      store/catalog.ts the catalog reads of `ensureIndex` and of a revert
      store/tables.ts  the module's DDL, read once (`indexTables`)
      store/tables.sql idx (a declared index's spec of table `tbl`, ready once built; `job` builds it)
      ddl.test.ts, entries.test.ts unit tests of the pure parts
    reads/             the query surface: get, list, query, count, search, find, the typed reads plugins get; entry
                       index.ts (re-exports only)
      types.ts         Uses (the parts a read takes), Handle (the parts and the project scope)
      shown.ts         `shown`: rows as readers see them (references by name, then each plugin's projection);
                       `versionsOf`: what a row write returns; a row as a read returns it
      rows.ts          get and list in one snapshot
      query/query.ts   query and count in one snapshot: compiled, columned, admitted, read
      query/types.ts   Request (a query, its link sort `By`, a `Count`), Admitted (a request and its implied bounds)
      query/checked.ts `checked`: a caller's query refused before any SQL (fields, directions, paths)
      query/language.ts the fields, logic keys and directions of the query language; a path as segments
      query/unsupported.ts a query library error as `unsupported`
      query/links.ts   `compileQuery`: conditions on a link compare names, resolved to uids; a sort by one scalar link
      query/columns.ts `columned`: a condition on a system field as one on its column
      query/sorts.ts   a sort by a row time or a plain path as its index key
      query/admission/served.ts `served`: a big table serves a query only through a ready index; the implied bounds
      query/admission/need.ts the index a query needs (its shape, `scan_refused` naming the entry) and which entries
                       serve it
      query/admission/conditions.ts the conditions of an AND-only `where`, equalities and ranges
      query/admission/big.ts a table found big, cached
      search/search.ts `searchAt`: the searched tables, a page of hits read as `get` reads them
      search/admission.ts a search through ready search indexes, else bounded by scanLimit
      find/find.ts     `findAt`: the values of a definition across tables, paged by (table, id, path)
      find/tables.ts   the tables that use the definition (places from the schema), admitted by scanLimit
      find/values.ts   the values of rows as `get` reads them, those `where` takes
      find/places.ts   the values at a place of a row (array items, recursions), path order; unit test places.test.ts
      find/types.ts    Finding (a find at a point), Using (a table and its places)
      store/library.ts the prisma-pg-json translation: `whereSql`, the library's sort parts and keyset condition
      store/filter.ts  a query's filter: its `where` and the bounds its index implies, for rows and a count alike
      store/sort.ts    a sort's parts: an index key or the library's
      store/cursor.ts  past the cursor row: a keyset condition, or for one sort part an index bound and the null group
      store/rows.ts    `queryRows`: a page of rows in sort order after the cursor row
      store/by-target.ts a sort by a link driven from the target table, the null group apart
      store/count.ts   a count (visibility inline, `upTo`)
      store/bounds.ts  the bounds an index implies for a served query's equalities and range
      store/scan.ts    admission's bounded version count; bitmap scans off for a served query
      store/matching.ts a `where` over values that are not rows (`find`)
      store/search.ts  a search's statements: versions per unindexed table, one union over a values tsvector
      store/fill.ts    a page filled by reads in turn
      store/run.ts     a statement's rows
      store/plugin-reads/reads.ts `reads`: the typed reads at a point (ctx.store), composed of rows.ts (by id, by uid, by
                       value, referring), names.ts (absent, names, lastNames, UUID), referrers.ts (counts, the
                       referrers page), removed.ts (the referrers of removed rows, one statement), history.ts
                       (everHeld, writtenMatching); holds.ts: a field holds a value, as its index matches
    rows/              row writes: the one write path, the rows a client writes, a patch, many rows, the bulk job
                       kinds; entry index.ts (re-exports only)
      types.ts         Uses (the parts a row write takes), Tables (a table by name, as a pass needs it), `LIST`
      refusals.ts      `rowsRefused`: a refusal naming the first rows by id
      write-path/path.ts `writePath`: the one write path of a Draft's changes over the hooks in their order; WritePath
                       (`prepare`, `prepareRows`, `persist`, `verify`, `around`, `stage`, `write`, `replace`, `lock`). A
                       logical row goes prepare → validate → before → persist → after, here only; rows reach it as
                       stored (names encoded before: client-writes/authored.ts). Callers choose only when they verify: a
                       batch after all its tables, a merge after its catalog, rows and removals, `replace` its removals
                       before its rows, a bulk removal in a later pass. One-event changes (a rename, a table, a schema)
                       go `persist` → `verify`, or `around`. In a job (`ctx.job`, its mode, never a plugin's concern)
                       nothing is locked; dependants it finds are recomputed before its switch. Raw writers, outside
                       the path: a migration's copy and an import's load, encode and unstage write rows at G in SQL
                       and a pass through the path follows each; a partial commit or revert moves versions; catalog
                       rows go through `writeCatalog` (data/tables) with the hooks of their caller
      write-path/types.ts Table, Writer (the hooks and a table by name), Part (one table's part of a change), TableRows,
                       Replaced, WriteOpts, ReplaceOpts
      write-path/hooks.ts the hooks of one event: `prepare`, `persist` (`before`, then the write), `verify` (`after`),
                       `around`
      write-path/prepared.ts `prepareRows`: rows prepared by the plugins, then validated (`invalid_data`, or listed in `bad`)
      write-path/stage.ts `stage`: every removal (one event per row, or one per table), then every table's rows (a row
                       equal to its stored form is not written again); `write` = `stage`, then `verify`
      write-path/replace.ts `replace`: the one place many rows are removed: all staged, then verified together (one event,
                       `before`), then the other rows through `write`
      write-path/removed.ts `removedTogether`: the removals of a table as one event
      write-path/lock.ts `lock`: the branch's advisory lock, then each key in hash order (`BULK`: more keys take one
                       branch-wide lock); none in a job
      client-writes/authored.ts `writeAuthored`: rows a client writes, names encoded against the batch and the store, then
                       written as one unit (the batch's unwritten rows read by uid while plugins prepare)
      client-writes/expect.ts `expect`: the expected versions in the Draft as read (`conflict`), then create-only rows
                       (`exists`); `byIds`: rows by id (`not_found`)
      client-writes/put.ts  `writeRows`: put, putMany
      client-writes/move.ts `moveIn`: rename, remove; `copyRow`: copy
      client-writes/batch.ts `batch`: its refusals in order, the puts, then the removals through `replace`
      client-writes/written.ts `written`: the versions a row write returns; `one`
      client-writes/transaction.ts `draftWrite`: a change that checks a version (a string `expect`) takes the Draft
                       exclusively; a create-only check (`expect: null`) stays under the shared lock
      patch/plan.ts    `plan`: a JSON Patch planned once against a table, values encoded as a put encodes them
      patch/refusals.ts the ops a patch refuses (`unsupported`): the op, a computed field, below a pair, a moved
                       reference, a value holding a field reference
      patch/apply.ts   `applyPatch`: a planned patch on a stored row, refused when it retargets field references
      patch/pointers.ts a pointer's schema path, a value at a path; unit test pointers.test.ts
      patch/types.ts   Planned
      many/many.ts     `many`: patch, patchMany, removeMany (inline up to `BULK` rows, else a job of that kind)
      many/select.ts   the rows of an id list or a filter, and the job's selection
      many/bulk-job.ts the bulk job kinds `patchMany` / `removeMany` (patch or remove; rows by filter or uids; a
                       removal: staged chunks, a removal pass, then a verify pass; replayed removals checked after each
                       drain); `changeRow`; `derivePass`: a pass that reads a table once through the write path
      many/removals.ts `repairRemoved`, `repairReplayed`: a job's removed rows through refs, its repaired uids kept;
                       `checkRemovalPlan`: a plan of an earlier build refused
      many/store/job.ts the rows a bulk job changes, as the SQL its generation reads them by; the rows it removed
    recompute/         dependants recomputed through the write path; entry index.ts (re-exports only)
      types.ts         Changed, Source, Probe, Due, Deriving
      derivation.ts    `derivation`: `readEdges`, `dependants`, `propagate` bound to the plugins, the write and the tables
      edges.ts         `readEdges` (a plugin's `reads`, cross-row formulas), a table's uid by name
      dependants.ts    `dependants`: the rows whose computed fields read changed rows, back along the hops; with a cap,
                       a table over it is many
      propagate.ts     `propagate`: dependants recomputed in the writing transaction up to `PROBE`, more by a
                       `recompute` job (a rename: name reads only); in a job, before its switch
      readers.ts       `readers`: a table and every table reading it, the tables a pending recompute leaves stale;
                       unit test readers.test.ts
      job.ts           the `recompute` job kind: a table through the write path; failed: its tables owed (`stale`),
                       switched: settled
  operations/        operations over a whole Draft or branch
    migrations/        schema change: the fronts, the migration job, the jsonb transform; entry index.ts
      save.ts          `migrating`: a migration or document save (also dry) as a waited job
      upgrade.ts       `upgrade`: the built-ins of a Draft to the code's versions
      draft-job.ts     `runDraftJob`: the one waited job of a Draft as an operation (a save, an import or apply)
      claim-migration.ts `claimMigration`: a merge takes the Draft's one migration
      save-plan/       what a save changes, refused before any job
        change.ts      the job's input (`Args`) and `planChange`: ops, one document (whole or a patch) or several, checked
                       when the save is enqueued and again when its job starts
        plan.ts        `plan`: per table or definition the target schema and the ops on its rows (a definition's ops placed
                       at every use)
        edit.ts        an op applied to a schema document (add, remove, move, cast)
        added-value.ts the value an added required field takes in existing rows
        document-ops.ts the ops between two documents by node identity, in an order the rows can take
        document.ts    `planDocuments`, `planDocument`
      job/             the `migrate` and `upgrade` job kinds
        enqueue.ts     the job to enqueue, refused now by the front; none when nothing changes
        migrate.ts     `migrate`: copy, loss consent, cast refusal, the switch, the declare, the report
        start.ts       the start at G: schemas prepared and compiled, unstored adds dropped, conversions and markers,
                       lenient `else` resolved, the step appended to each target's log, the schema events
        markers.ts     the `derived` markers of a step
        events.ts      the schema events of a step's targets (`schemaEvents`, also an import's)
        declare.ts     the indexes of the targets registered after the sweep, in its fenced transaction on the worker's
                       client (`declareTargets`, also an import's)
        report.ts      the counters of a migration and its report
      store/transform/ migration op -> jsonb SQL text ('*' = every array element / dictionary value; a recursion as a
                       pg_temp function; encode / decode a link field)
        jsonb.ts, steps.ts, recursion.ts, transform.ts (the lateral steps, uncastable and lost conditions, a
                       migration copy's change and loss counts)
      store/replay.ts  the steps replayed over stored or in-memory rows (a merge, a compare; `text`: data as JSON text)
      save-plan/added-value.test.ts unit tests of the pure part
    changes/           what differs between two points; entry index.ts
      diff.ts          `diff` and its summary
      compare/         `compare`: field-level points of the diff, paged in write order with at most 20 × limit candidates
                       per call (a page may be short while `next` is present)
        compare.ts     the page: candidates in index order, batch by batch
        walk.ts        the position in the walk: ranges, passes, the one-sided tables, the batch size
        reading.ts     what one compare reads once: catalogs, tables, direction; a table's steps between the points
        entries.ts     the entries of a batch: table entries, and row entries with their points and notes, shown as
                       each side's readers see it
        aligned.ts     rows of `from` brought into the `to` shape by the log's shape steps
        origins.ts     origins derived at read (formula, migration, removal, authored; unknown off a forward read)
        points.ts, exact-numbers.ts (lossless JSON numbers)
      history.ts       `historyAt`: the history of a row or table along the lineage
      migration-log.ts `stepsAfter`, `logOps`: a migration log after another (merge replays them too)
      field-units.ts   `unitIn`: a field compared and merged as one value
      store/history.ts the versions of a uid along the lineage, changed fields
      migration-log.test.ts, compare/walk.test.ts, compare/exact-numbers.test.ts, compare/points.test.ts unit tests of the pure parts
    packages/          export and import of a package; entry index.ts
      format.ts        the package format: its version, piece paths, a part's checksum, a catalog line's kind, the
                       assets the plugins find in a row, an ambiguous field path refused; unit test format.test.ts
      types.ts         Handle (the project the operations act in), Named (with its name, an export's source)
      export/          export: a revision as a package (manifest, catalog, row pieces in id order, files)
        export.ts      `exported`: one committed revision in one snapshot, the catalog part, the manifest last
        rows.ts        a table's rows into pieces a page at a time (lossy numbers refused), the files they hold;
                       Output (the folder and the options)
        part.ts        a part written in batches with its size, line count and checksum
      import/          import and apply: the `import` and `apply` job kinds
        run-import.ts  `packaged`: a package into a Draft as a waited job
        admission.ts   `admitImport`: the manifest, the target's state and the options, refused when the job is enqueued
        job.ts         `importer`: the kind and the handler of each pass
        start.ts       the start at G: the package checked, the catalog matched and staged, the migration, the plan
        read-package.ts the package read from its folder: the manifest by its checksum, a part's lines, its completeness
        catalog.ts     catalog lines checked, built-ins compared, entries matched (uid, then name), x-ids aligned
        staging.ts     the catalog at G: renames first, new entries written, a table's moves through the write path
        plan.ts        the report's catalog part, the passes in order; unit test plan.test.ts
        load.ts        `load`: a piece raw at G under derived uids
        reconcile.ts   `reconcile`: rows of another table, adoption, clashes, the mirror's removal plan
        rows.ts        `encode`, `unstage`, the mirror's `remove`
        schemas.ts     `schemas`: the staged schemas verified, the file list counted
        report.ts      `report`: the rows per table counted from G
        types.ts       Args, Manifest, Part, Line, Matched, TableSets
      store/export.ts  the revision exported
      store/load.ts    uids ever held in a lineage; a piece inserted at G
      store/fragments.ts the package's rows at G, the Draft's at the base, the unmatched ones
      store/reconcile.ts rows of another table, adoption, clashing ids, rows only the target has
      store/staged.ts  encode pages, rows equal to the Draft's unstaged, the report's counts, the derive pass
    partial/           partial commit and revert of a selection; change sets; entry index.ts
      partial.ts       `partial`: commit or revert of a selection as a sequence of the parts below
      request.ts       the request (`Part`) and what it reads under the branch lock: the Draft's changes, table names
                       at Head and Draft; the Draft's compiled tables, read once the selection is resolved
      selection.ts     `items`, `Item`: the one selection resolver for partial, change sets and merge
      take-selection.ts what a selection takes: whole versions, fields, tables, what goes along, the versions read
      refusals.ts      what the base knows a selection needs before a write (`incomplete_selection`)
      fields.ts        rows built from selected fields, prepared and validated
      landing-checks.ts the checks where the change lands: ids held twice, unresolved `$ref`, `checkPartial`,
                       `beforeCommit`
      change-sets.ts   change sets: `branch.sets` (name -> items by uid) while the Draft lives
      store/partial.ts partial commit and revert: the versions written at D, the next free revision number,
                       publish/unpublish
      store/change-sets.ts the sets of a Draft on its branch row; `leaveSets`
      store/tables.ts  the module's DDL, read once (`partialTables`)
      store/tables.sql set_left (rows that left a change set)
    merge/             merge and cherry-pick; entry index.ts
      merge.ts         `merge`: the request (a copy of `from`) and the source's admission under the target lock; the
                       plan, then the executor's steps
      schema-rules.ts  what the plan asks of the schemas (derived paths, units, frozen markers), from the trees
      plan/            the writes that bring the source into the target's Draft
        plan.ts        `plan`: catalog rows, then the steps (placed, replayed), then rows; its refusals
        state.ts       the plan's state and types (`Write`, `Rules`, `Steps`), the target's row
        reading.ts     what a plan reads first: base, catalogs, changes, selections, history
        history.ts     the source's rows at the recorded merge points (credit)
        row.ts         one changed row: its three versions, the selection, the decision, the write
        values.ts      the three-way merge of a row, its id and its fields; unit test values.test.ts
        derived-free.ts a row without derived values; whether the target took the row before
        definitions.ts a definition's steps placed on the target's own use sites
        replay.ts      the steps replayed on base and target rows; unreproducible formulas refused
      write/           the plan as ordinary Draft writes
        state.ts       the writers' state: the write path, the context, the events so far
        moves.ts       removals and renames in an order that frees ids
        tables.ts      catalog writes and schema events
        rows.ts        row writes per table through the write path
        checks.ts      ids held by other rows, rows a merged schema refuses, `after` hooks, ids held twice
      store/history.ts a merge's base revision and recorded points, through the fragments of `versions`
    retention/         seal, sweep, purge, project and branch deletion; entry index.ts
      retention.ts     `retention`: the methods of a project handle, one line each
      locking.ts       what they share: the project lock in a live project, a read snapshot
      branches.ts      a branch deleted, restored or purged, with a cascade
      projects.ts      `projectRetention`: a project deleted, restored or purged
      purge-request.ts a purge admitted (no unfinished job, no stored request naming one), waited for as an operation
      settings.ts      pins, the policy of a project or a branch
      policy.ts        a policy checked, as stored; unit test policy.test.ts
      squash-request.ts a squash on demand: the policy and floor, a dry run, the run queued
      jobs/            the job kinds, each step its own transaction, never failed
        purge.ts       `purge`: versions in chunks, orphan indexes, the owners' records, the rest
        squash.ts      `squash`: the keep rule, the deciding step under the project lock, the sweep by groups
        seal.ts        `seal`: the versions since the last seal end the ones before them
        runs.ts        a run's live branch, the time box of a step, the end of a run
      store/tables.ts  the module's DDL, read once (`retentionTables`)
      store/tables.sql sealed (the seal's mark per branch)
      store/policy.ts  the commit-side enqueue (`afterCommit`), the policy in force, the policy setters
      store/pins.ts    a revision pinned or unpinned
      store/family.ts  a branch with its descendants, deleted ancestors, a project and its branches locked
      store/purge.ts   a request naming a job, the purge job, versions in chunks, the last step
      store/keep.ts    the keep rule (one statement)
      store/squash.ts  the deciding step, the two-pass sweep; its performance test squash.perf.test.ts (opt-in:
                       RETENTION_PERF_URL), a chunk's work flat along the sweep
      store/seal.ts    the unsealed range, a seal chunk, the mark moved
    drafts/            full commit and revert, composed from the parts below; entry index.ts
      types.ts         Uses, Handle (the project the operations act in), Locked (a Draft the caller locked)
      fork.ts          `fork`: a branch at a revision
      commit.ts        `commit`: whole, or a selection
      revert.ts        `revert`: whole by detach (a job, refused while a job runs), or a selection in the call
      commit-or-revert-part.ts a part of the Draft committed or reverted, change sets pruned after it; a revert's orphan indexes
                       dropped in the call
      draft.ts         `draft`: the Draft's version and whether it differs from Head
      change-sets.ts   change sets written, listed, published or dropped as a part
  api/               the composition: builds the parts, registers the job kinds, the handles (nothing below imports
                     it); entry index.ts (re-exports only)
    create.ts          `create`: the pools, the parts, one worker, the root handle; the host's hook asked after the
                       stamps are checked
    job-kinds.ts       the job kinds and the handler of each
    lifecycle.ts       init (the owners' DDL in order, project `default`), reset, close
    compose/
      compose.ts       `compose`: the parts of an engine (classes Schemas and Edges, the hooks in order built-ins →
                       references → indexes → plugins, the write path); Parts, Core
      engine-hooks.ts  the built-ins check (`upgrade_required`), the declared-indexes hook
      point-context.ts a context at a point (`ctxOf`)
      draft-context.ts a Draft change after the guard admits it (`draftContext`, `inDraft`, `inDraftExclusively`)
      owner-sql.ts     an owner's SQL outside any point, for a live project
    handles/
      project.ts       the handle of a project: the method groups, retention, the plugins' `api`, the recorder's
                       `audit`, guarded
      admin.ts         the root's own methods: projects (list, create with a seed, a handle) and their retention
      types.ts         Scoped: the project a handle acts in
      methods/         one file per group of public methods, each a feature's call: versions.ts, schemas.ts (tables,
                       schema saves, definitions), documents.ts (a document as written or as a builder object),
                       jobs.ts, change-sets.ts, rows.ts, reads.ts, packages.ts, indexes.ts
```

Only `data/refs/` and `data/recompute/` know that references exist, through the `edge` and `reads` a plugin declares.
One keyword of a plugin is named in `src/engine`: `x-sys` (system fields), which the stored view and the query columns
read (`schema-model/stored-view.ts`).

## Limits

There is no `rebuild` in the API: indexes are the only derived link data, and the operator tool `ensureIndex` builds
one.
