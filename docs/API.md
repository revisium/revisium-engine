# Engine API — reference

Every public method and every rule a caller may rely on. Types: `src/engine/foundation/types/`, exported by the package
root `@revisium/engine`. Model and walkthrough: [OVERVIEW.md](OVERVIEW.md),
[GUIDE.md](GUIDE.md).

Contents: [API rules](#api-rules) · [Limits](#limits)
1. [Conventions](#1-conventions) — points, names, ids, selections, paging, jobs, errors
2. [Engine and projects](#2-engine-and-projects)
3. [Draft, commit, revert](#3-draft-commit-revert) — incl. partial commit and change sets
4. [Branches and merge](#4-branches-and-merge)
5. [Tables and definitions](#5-tables-and-definitions) — dialect, `$ref` scopes, built-ins, upgrade
6. [Schema changes](#6-schema-changes) — documents, ops, dry runs, paths, casts
7. [Rows](#7-rows) — put, patch, many rows, batch, versions, notes
8. [Queries, search, indexes](#8-queries-search-indexes)
9. [Diff, compare, history, revisions](#9-diff-compare-history-revisions)
10. [Jobs](#10-jobs)
11. [Links and references](#11-links-and-references) (links plugin)
12. [Formulas](#12-formulas) (formulas plugin)
13. [Files](#13-files) (files plugin, demo)
14. [System fields](#14-system-fields) (system plugin)
15. [Export, import, apply](#15-export-import-apply)
16. [Retention](#16-retention)
17. [Requests and admission](#17-requests-and-admission)

---

## API rules

Every method follows these rules; a new method is checked against them.

1. **Order of arguments.** Scope first (`At` for content reads, the branch name for writes and branch metadata), then
   the addressed thing (`table`, `id`), then the payload, then one options object. Nothing optional before it, no
   positional booleans. A call that involves two points names the target first (`merge(branch, from)`).
2. **Verbs.** `create` / `delete` (+ `restore`, `purge`) for named things; `put` / `remove` for rows; `set` (a whole
   document) and `patch` (JSON Patch) for edits; `rename` for a name, `move` for a place; `add` / `remove` for members
   of a set. Reads are nouns (`tables`, `schema`, `job`); rows read with `get`, `list`, `query`.
3. **One word per concept** across methods, options, results, job kinds, errors, docs and the builder.
4. **Addressing.** Rows by `(table, id)` in calls and `{ table, id?, path? }` in data (selections, subjects, results).
   Definitions by bare name in their methods; `project:<name>` only inside documents and in catalog-wide outputs.
5. **Paths** are `Path` arrays everywhere, except where a standard or stored data fixes text: JSON Patch pointers, the
   query dialect, field-reference values.
6. **Reads round-trip.** A read returns what the matching write accepts, with the `version` of anything mutable. A
   missing row reads `null`; anything else missing is `not_found`; `retention()` returns `null` for "no policy".
7. **Write results.** Row writes `{ version, pending? }`; operations `{ job?, done, result? }`; other Draft writes
   `{ draft, pending? }`; commits the `Revision`; creators of branches and projects their info; deletes `void`.
8. **Concurrency.** Every write of something with a version takes `expect`; the Draft as a whole takes `expectDraft`.
   Every write is idempotent under a request id (§17).
9. **Paging.** `{ after?, limit? }` → `{ items, next? }`; `next` is opaque and absent on the last page.
10. **Async.** Only operations wait, and only `wait` decides. Side-effect jobs are returned in `pending`, never waited
    for silently. Every job a caller can observe is listed by `jobs` and readable by `job`; states `queued | running |
    done | failed | cancelled`. One exception: a purge's job removes itself with what it purges (§16).
11. **Dry runs** are `dry: true` on the method itself and return the same result type without writing.
12. **Errors.** One code per situation, chosen by what the caller does next: `conflict` = re-read and retry; `exists`,
    `in_use`, `invalid_state`, `too_large`, `unsupported`, `not_found`, ... come back as long as nothing else changes.
    A refusal about specific things lists them in `subjects`.
13. **Options.** The same name always has the same meaning and type. Booleans only for "also do X" or consent
    (`allowX`); choices are string enums.
14. **Data formats.** Times are ISO-8601 UTC strings named `<event>At`; ids are opaque strings; counts are numbers named
    after what they count.
15. **Plugins and the builder** follow the same rules: a plugin method is shaped like a core method; the builder only
    builds documents and never calls the engine.
16. **Refusal precedence.** When several refusals apply, the first in this order wins: expected versions (`conflict`),
    then existence (`not_found`, a name or id taken, a row given twice), then validity (`invalid_data` and the rest).
    A call too large to read (`too_large`) is refused before all of them. `fork` checks "from a Draft" before "name
    taken".
17. **Arguments.** A call takes its arguments when it is made: each plain object it is given (options, an `At`, a row's
    data; of any realm) is copied one level deep, so changing its fields after the call changes nothing. The copy keeps
    every own property, enumerable or not, and the object's prototype; an accessor stays an accessor and is read when
    the call reads it. Nested objects and lists are not copied: the caller leaves them as they are until the call
    settles. Any other object (a class instance, an object of another prototype) is passed as it is.

---

## 1. Conventions

**Points.** A read takes `At`: `{ branch, at: 'draft' }`, `{ branch, at: 'head' }` or `{ rev }`. A write takes a branch
name and always writes that branch's Draft.

**Names.** Branch names are unique in a project; table names are unique at a point. Reserved: a table name may not start
with `project:` or `builtin:` (definitions) or `set:` (change sets): `unsupported`.

**Host tables.** A table whose name starts with `host:` (e.g. `host:views`, where the host keeps its views) is an ordinary
table in everything: schema, rows, references, commit and partial commit, merge, export, `diff`, `compare`, `history`. The
one difference: `tables(at)` and a `search` without `tables` leave it out unless given `{ host: true }`. The engine does
not check who creates one: the host is its only caller and refuses the prefix in its users' input.

**Ids.** Revision ids and job ids are opaque strings, unique in the whole database. A branch name, a revision id or a job
id of another project is `not_found` in every method; tables, rows, history, change sets, jobs, links and formulas of
one project are never seen from another.

**Selections** (`Select = { table, id?, path? }`): a table (its schema change and all its row changes), a row, or one
object field of a row (`path`, a list of keys; an array field is one unit). Used by partial commit and revert, change
sets and merge. A `path` that is not a list of names (`'size'` for `['size']`) is `invalid_data`. Ids and table names may be given as in the Draft or as in the Head (merge: as in the source); a name
both hold for different tables means the Draft's table.

**Paths.** A field path is a `Path`, a list of keys: `'*'` = every item of an array (or value of a dictionary), an
index (as a string) = one concrete position (`linksFrom`). Text only where a standard or stored data fixes it: JSON
Patch pointers, the query dialect, field-reference values (`builtin:FieldRef`, §11).

**Paging.** Every paged read (`list`, `query`, `search`, `find`, `compare`, `history`, `revisions`, `backlinks`,
`references`) takes `{ after?, limit? }` in its options (`Paging`; default size in [Limits](#limits)) and returns a page
`{ items, next? }` (`Page<T>`). `next` is an opaque cursor, absent on the last page; pass it as `after` for the next
page. A query keeps its own dialect: `take` (page size) and `after` inside `Query`.

**Schema arguments.** A method taking a schema document (`createTable`, `setSchema`) also takes an
object holding it as `schema` (`Built`, e.g. the schema builder's table or edit, or a read); one taking a definition
(`createDefinition`, `setDefinition`) takes `(name, document)` or `{ name, schema }` (`Named`, e.g.
the builder's `s.def` or `s.edit`). The two never mix up: `schema` is no keyword of the dialect (the validator refuses it as an
unknown keyword), so a document's root never has it, and an object with a `schema` member is read as its holder. A
holder's `expect` (the builder's `s.edit` sets it to the version it was made from) is the save's `expect` unless the
options give one; a read's `version` is not.

**Reads round-trip.** A schema read returns what its save takes: `schema(at, table)`, `definition(at, name)` →
`{ name, schema, version }` (`SchemaInfo`), `definitions(at)` → a list of them; each fed back to `setSchema`,
`setDefinition` or a project seed as it is.

**Results.** One shape per kind of write (types in `types/writes.ts`):
- a row write (`put`, `patch`, `rename`, `remove`, `copy`, `upload`) → `{ version, pending? }`: the version the row
  shows now (the one `get` reads; a removal's last); `putMany` and `batch` → `{ items: [{ table?, id, version }],
  pending? }` (`table` in a batch);
- a Draft write without rows (tables, definitions, change sets, `dropChangeSet`) → `{ draft, pending? }`: the Draft's
  `version` after it (§3);
- a commit (`commit`, `publishChangeSet`) → the `Revision` `{ rev, committedAt, parent, message? }`; `fork`, `restoreBranch` → the
  `BranchInfo`; `createProject`, `restoreProject` → `{ name }`;
- an **operation** (a call that may run a job: `migrate`, `setSchema`, `patchSchema`, `setDefinition`,
  `patchDefinition`, `upgrade`,
  `patchMany`, `removeMany`, `revert`, `merge`, `import`, `apply`, `ensureIndex`, `squash`, `purgeBranch`,
  `purgeProject`) → `{ job?, done, result?, pending? }`. `job`: the job it ran (none: it finished in the call); `done`:
  it has ended; `result`: what it reports (a save's `MigrateResult`, dry or not; an apply's `ApplyResult`; a merge's
  `{ changes }`; `patchMany`'s and `removeMany`'s `{ rows }`; a squash's `{ removed }`, a dry squash's revisions).

**Type names.** An options object is `<Method>Options` (`MergeOptions`, `HistoryOptions`, `SaveOptions` for the schema
saves), a result of its own `<Method>Result` (`MigrateResult`, `ApplyResult`); shared fragments keep their names
(`Paging`, `Cast`, `Expect`, `Wait`, `Dry`).

**Jobs.** Heavy calls start a job (§10) and wait for it by default: same result and refusals as without a job; a waited
call throws the job's error, `internal` included. `{ wait:
false }` only decides whether to wait: the call returns `{ job, done: false }` at once (`waitJob(job)` gives the
operation later). `pending`: the ids of jobs the call started as a side effect and never waits for, those that change
what the Draft shows or serves (index builds of declared indexes, formula recomputes of more dependants than [Limits](#limits) allows in the call);
`waitJob` each to wait. Maintenance (the seal after a commit, a policy's squash run) is never listed.

**Dry runs.** `dry: true` on a save (`migrate`, `setSchema`, `patchSchema`, `setDefinition`, `patchDefinition`), `apply` and `squash` runs
the same checks and keeps nothing; the operation's `result` is what the call would do.

**Errors.** Every refusal is `EngineError { code, message, subjects }`, one code per situation, chosen by what the
caller does next: only `conflict` is worth a retry (re-read, then write again); every other code is refused again as
long as nothing else changes. `subjects: Select[]` names what it refers to (the first ones, [Limits](#limits)): rows, tables (no `id`),
definitions (`project:<name>`), fields (`{ table, path }`), branches (`{ table: '#branches', id }`); a refusal about
specific things always lists them. The cap holds for every refusal, a job's `error.subjects` included. A refused call changes nothing (the Draft's `version` stays). When several refusals
apply, the first wins: [refusal precedence](#api-rules), rule 16.

| Code | Meaning |
|---|---|
| `not_found` | branch, revision, table, row, job, change set or project does not exist (or belongs to another project) |
| `conflict` | concurrency only: an expected version differs; the `expectDraft` version moved; a request id reused for another call |
| `exists` | a name or id is taken (table, definition, branch, project, change set, a row on `rename`/`copy`, a file key); a row already in another change set; an id given twice in one write |
| `in_use` | a removal of something others use; `subjects` = the users (a definition: tables; a linked table: the linking tables; a linked row: its referrers; a field: the index (`{ table }`) or formula (`{ table, path }`) reading it; a branch: the branches below) |
| `invalid_state` | the target is not in the state the call needs: `import` into content, `apply` on an edited Draft, deleting `main` or `default`, purging a live branch or project, restoring under a deleted ancestor, `squash` with no policy, a purge a stored request names, a `removeMany` job saved by an earlier build (run it again) |
| `too_large` | over a cap; the message names it (every cap: [Limits](#limits)) |
| `invalid_data` | data does not match the schema; a schema or formula that cannot be accepted |
| `migration_pending` | the Draft holds a migration (a queued or running one is `job_pending`) |
| `upgrade_required` | a write into a table using an older built-in; a merge across built-in versions |
| `cast_failed` | a migration cast cannot convert some rows |
| `dangling_ref` | a reference to nothing: a row, table, field or definition (`$ref`) that does not exist |
| `scan_refused` | a query or search on a big table that no ready index serves; a `find` over more than `scanLimit` versions |
| `incomplete_selection` | a partial commit/revert/merge would break a state; `subjects` = what to select too |
| `merge_conflict` | changed on both sides; `subjects` = the conflicts (the first ones, as every refusal) |
| `upload_pending` | a commit would publish a file not uploaded yet; `subjects` = those rows |
| `job_pending` | the branch has an unfinished job this call must not cross |
| `stale` | a recompute the Draft owes failed; `subjects` = the stale tables |
| `cancelled` | the job waited for was cancelled |
| `unsupported` | a form or operation the engine never supports, in any state |
| `data_loss` | a schema step would erase uncommitted values; pass `allowLoss: true` to consent |
| `forbidden` | the host's `admit` hook refused the call |
| `no_changes` | a commit (full, partial, change set) whose result equals Head |
| `internal` | an unexpected error in a job, not a refusal: its `error.code`, and thrown by a call or `waitJob` that waited for it |

---

## 2. Engine and projects

### `create(databaseUrl, plugins?, options?) → Engine`
Exported by `@revisium/engine` as `create` (also its default export); the package has this one entry point. Opens a pool on the database. `options`:
- `worker` (default `true`): this instance runs a worker that takes jobs (§10). `false`: it only serves calls; some
  process must run a worker, or jobs never finish and committed versions are never sealed (reads stay correct, slower).
- `scanLimit` (default in [Limits](#limits)): a table with more versions is "big" (§8).
- `admit`: the host's hook (§17), read once by `create` and called as a method of `options`: replacing it later
  changes nothing.
- `workerUrl`: a connection string for this instance's worker (jobs, index builds); default: `databaseUrl`.
- `lease` (ms, default in [Limits](#limits)): how long a job stays with a worker that stopped renewing it (its process died); then
  another worker takes it. A partial revert holds a lease of this time on each index it drops, renewed the same way.
- `audit`: a recorder of what calls did (§17 "The recorder"); none by default, and then nothing is noted or written.

The engine keeps no session state: it works directly and through any pooler, transaction-mode ones included.

Plugins: `@revisium/engine` exports `links`, `tableRefs`, `fieldRefs`, `formulas`, `files`, `filesPlugin(version)`,
`system`, and the types of their public methods, `LinksApi`, `FilesApi` and `FilesAdmin` (`files` is a
`Plugin<FilesApi, FilesAdmin>`), and of the audit module's, `AuditApi` and `AuditAdmin`. A plugin is passed to `create`
as it is; its type `Plugin` is opaque: its members are not part of the public contract in 1.0 (no plugins of one's own).
`create` is typed by its plugins and its `audit` option: it returns `Engine<A, R>`. `A` holds the methods of every
handle (`Project<A>`): the plugins' (`LinksApi & FilesApi` with links and files), plus `audit: AuditApi` with the
`audit` option. `R` holds the root's own: `FilesAdmin` with files, plus `audit: AuditAdmin` with the option. A root
method replaces an every-handle method of the same name (`usage`). Without the plugin or the option, its members are
absent. A plugin list kept in a variable needs `as const`.

Limit: pass one literal plugin list. A choice between lists, such as `cond ? [files] : [links]`, types the engine with
the methods of both lists, while only the chosen plugins are installed: a method of the other list type-checks and is
missing at run time. Write two `create` calls instead, one per list.

### `init() → void`
Makes the engine's tables if they are missing, with project `default` (branch `main`), stamped with the storage format.
Tables already there in this engine's format are kept as they are; tables in another format (or without the stamp):
`unsupported`, nothing changed. Safe on every start and beside other engine instances.

### `reset() → void`
Drops the engine's tables and makes them again, as `init` on an empty database. Every handle taken before is void. For
tests only; other engine instances on the database must be stopped.

### `close({ timeout? }) → void`
Stops this instance's worker and closes the pool. A job's step in flight ends first. An index build in flight may end
within `timeout` (ms, default: the `lease`, [Limits](#limits)); one still running then, or still waiting for its index
name, is cancelled, and its job stays queued for any worker, its tries as they were before the build began. Its
statement ends at most a quarter of the lease after the timeout. The options type is `CloseOptions`.

### Handles
The `Engine` is also the handle of project `default` (its project methods act on `default`). `project(name)` returns
another project's handle (`not_found`); it has every project method but `init`, `reset`, `close`, `createProject`, `project`,
`projects`, `deleteProject`, `restoreProject`, `purgeProject`, `freed`, `forgetFreed`.

### `createProject(name, { root?, definitions?, tables? }) → { name, pending? }`
Makes a project with its first branch, named `root` (default `main`; e.g. `master` for a project imported from
production), whose first revision holds the plugins' built-ins (§5). The first branch is the one without a fork point:
only the project's delete removes it (§16). `init`'s project `default` has `main`. The seed `{ definitions?, tables? }`
is written into the first branch's Draft as `createDefinition` / `createTable` would, definitions first, uncommitted.
`definitions` is a list of `{ name, schema }` as `definitions(at)` returns it (another project's list is a seed as it
is: built-ins in it are skipped, the project has the engine's); `tables` maps a name to its schema. Uncommitted (review by `diff`, then commit or revert). Refusals: `exists` (name taken); any refused seed entry
refuses the whole call and leaves no project.

### `revision(rev) → RevisionInfo & { project }` (root)
The root's form of `revision` (§9): a revision of any live project, with its project's name. `not_found` as there.

### `projects({ deleted? }) → ProjectInfo[]` · `project(name) → Project`
Projects by name, `{ name, deletedAt? }`: the live ones, or with `deleted: true` the deleted ones (§16). `project`: a
handle (bound to no call context; `not_found`).

### `branches({ deleted? }) → BranchInfo[]`
By name: `{ name, head, forkedFrom, deletedAt? }`. `head` = the last revision (a new project's first branch starts at
its built-ins revision); `forkedFrom` = the revision it started from, `null` for the first branch. `deleted: true` lists the deleted
branches instead (§16), each with its `deletedAt`.

---

## 3. Draft, commit, revert

Every branch has a **Head** (last commit) and one **Draft**. All writes go to the Draft. The Draft's changes are net:
a row edited and edited back, renamed and renamed back, or added and removed (a table too) is no change.

### `draft(branch) → { version, changes }`
`changes`: the Draft differs from Head. `version` (opaque) moves with every change of the Draft: any write, a job's
switch, a commit, a revert. Used by `expectDraft` (§17). A row write that writes nothing (equal to the row) moves it
too; a refused call, a dry save and a save that changes nothing do not.

### `commit(branch, { select?, message?, dry? }) → Revision`
Turns the Draft (or the selection) into a new immutable revision; returns it, `{ rev, committedAt, parent, message?,
along? }` (`along`: what a partial commit took along, below). `message` (its size: [Limits](#limits)) is kept with the
revision and returned by `revisions`. The committer is the call's `actor` (§17), for the audit
module. `dry: true`: the same commit rolled back: the same refusals and result, nothing kept.
- `invalid_data`: a message over its [limit](#limits). Nothing is committed.
- `no_changes`: the Draft, or the selection, equals Head. No revision is made.
- `job_pending`: the branch has an unfinished job. `stale`: a failed recompute left tables stale (§10).
- `upload_pending`: a published version holds a pending file (§13).
- Selection refusals: below.

### `revert(branch, { select?, wait? }) → Operation`
Drops the Draft's changes (or the selection's). A full revert keeps the built-ins revision. Refused `job_pending`
while a job is unfinished (it never cancels one: cancel first, then revert). A full revert is itself a job
(`kind: 'revert'`, named in `job`; `wait` as for every job): the Draft's changes are gone from every read at once, and
the job deletes them. The job ends by dropping the indexes of the tables created in the Draft. A partial revert
finishes in the call, dropping those indexes after its commit; a drop that cannot hold the lease of its index name
fails the call with the revert committed ([storage.md](architecture/storage.md), Drops).

### Partial commit and revert
`commit(branch, { select })` publishes only the selection (a field: the Head row with that field from the Draft); the
rest stays in the Draft unchanged. `revert(branch, { select })` returns the selection to Head; the rest stays. Diff Head → Draft
afterwards shows the remaining changes only.

A table name selects the table the Draft holds under it; a name only the Head holds (a table renamed or deleted in the
Draft) selects that table. One addition is made, because a name or an id is never held twice: a selected table takes along,
whole, the table that holds its name where the selection lands (the Head for a commit, the Draft for a revert), and that
one the table holding its name in turn. Example: the Draft deleted `t` and created a new `t`; `commit({ select: [{ table:
't' }] })` publishes the new `t` with its rows and the deletion of the old one (`{ table: 't', id }` names a row of the
new `t`). The same for a table renamed away (`t` → `z`) while a new table took `t`: the rename is published with the new
`t`. A revert of the new `t` drops it and leaves the old one deleted; a revert of `z` (back to `t`) drops the new `t` too.
A committed row likewise takes along the Head row holding its id, and so on: the Draft removed `b` and renamed `a` to `b`;
`commit({ select: [{ table: 't', id: 'b' }] })` publishes the removal of the old `b` and the rename. The result's `along`
(also of a dry run) lists what was taken along: tables by name, then rows `{ table, id }` by the id they held. A partial
revert takes no row along: it is refused (below).

Apart from that, the engine never adds to a selection by itself. It refuses with `incomplete_selection`, `subjects` = what
to select too, when:
- a row of a table new in the Draft is selected without the table;
- a migration is selected in part (it goes whole: every table it migrated; a definition migration: the definition and
  every table it migrated; a document save after a migration: every table it touched);
- a field of a new, removed or renamed row is selected;
- a partial revert would leave an id held by two rows: the other holder is named;
- a published row would link to a row that is not published (new or renamed in the Draft); a published removal would
  leave a published link to it; a partial revert would leave the Draft with such a link (a rename publishes alone; any
  selection whose result is valid is allowed);
- after the operation a table or definition would not resolve where it lands (the new Head; the Draft after a revert):
  each missing ref named as `{ table: 'project:<name>' }` (a definition published without one it uses, a deleted
  definition published alone while the Head still uses it, a definition reverted while a Draft table uses it);
- a plugin's check fails (links, table and field references, formulas: §11, §12); a merged field row that does not
  validate (select the whole row).

Also: a path into an array is refused; a path below a link pair names the pair; a selection matching no Draft change is
`not_found`.

### Change sets
A named, saved selection of Draft changes that several writers fill over time, then publish or drop as one. Sets live in
the Draft: a full `commit` or `revert` ends them all; revisions and `diff` never show them; history does not list them;
merge does not carry them.

- `createChangeSet(branch, name)`: `exists` if it exists.
- `addToChangeSet(branch, name, select[])`, `removeFromChangeSet(branch, name, select[])`: selections as for a partial
  commit. A row with no Draft change is `not_found`. Removing a row without `path` removes all its items. A row (or
  table) is in one set at a time: adding it to another is `exists`, the message names the set holding it,
  `subjects` = the selection.
- `changeSets(branch) → { name, select, changes }[]`: the sets of the branch's Draft by name; `select` with current names (a set follows
  renames of its rows and tables); `changes` = the `diff` entries its publication would make. A selected change that is
  no longer a change (reverted, written back to the Head value, published another way, merged away) silently leaves the
  set and does not come back.
- `publishChangeSet(branch, name, { message? }) → Revision`: `commit(branch, { select, message })` of its selection, same refusals
  (`incomplete_selection` names what to add; the set and the Draft stay unchanged); the set ends; returns the revision.
  `no_changes` for an empty set.
- `dropChangeSet(branch, name, { revert? })`: ends the set; with `revert: true` it first does
  `revert(branch, { select })` of its selection (same refusals).

---

## 4. Branches and merge

### `fork(name, from: At) → BranchInfo`
A new branch from a Head or a revision of another branch (not from a Draft). Branches never see each other's later
changes. A Draft as `from` is refused before a taken name.

### `merge(branch, from: At, { select?, resolve?, allowLoss? }) → Operation<{ changes }>`
Brings the changes `from` (a Head, a revision or a Draft of any branch) made since the base into the Draft of `branch`: the newest
revision both sides see, or the source point of an earlier whole merge when that is newer
([merge.md](architecture/merge.md#the-base)); then commit (also partially) or revert as usual.
- **Identity**: rows keep it; a row added or renamed in the source is the same row in the target.
- **Rows**: a row only the source changed takes the source's state. A row both changed merges by object field (an
  array is one unit; a union value is one unit; a link pair is one value): different fields both go in. Conflicts: the
  same field changed to different values, remove vs change, renames to different ids, a row added on both sides with
  one id and different data (also when a link names it). Rows added on both sides with one id and equal data are no
  conflict: the target's stays.
- Formula fields never conflict (recomputed on the merged row). System fields are not stored, so never conflict; a row
  whose data the merge changes shows `updatedAt` = the time of the merge.
- Changes the target already has are not conflicts: merging twice changes nothing.
- **Tables and definitions** travel the same way (added, renamed, removed; a schema is one unit). A schema changed in the
  source becomes the Draft's one migration: `migration_pending` if the Draft already holds one; a conflict if the target
  changed that schema too. A table removed on one side and changed on the other (its rows count: a source that
  removed a table where the target added or changed rows) is a conflict `{ table }`; `resolve` on the table decides it
  (`theirs` removes the table, `ours` keeps it). A row change in a table the target removed is a conflict `{ table }`. A
  row the target added or changed since the base, in a table whose schema the merge changes,
  must match the merged schema, else it is a conflict `{ table, id }`. A replay that would erase an uncommitted value of
  the target is `data_loss` unless `allowLoss: true`.
- **Links** follow identity: a rename on one side and a new link on the other merge without conflict.
- **Conflicts** refuse the whole merge with `merge_conflict`, `subjects` = the conflicts, the first ones ([Limits](#limits)); a merge again after resolving them names the next (`{ table }` schema, `{ table, id }`
  row, `{ table, id, path }` field); nothing changes. `resolve: [{ table, id?, path?, take: 'ours' | 'theirs' }]`
  decides the conflicts of a table, row or field and below it.
- **Limits.** `resolve` does not decide three conflicts: rows added on both sides with one id and different data, a
  row change in a table the target removed, and a target row the merged schema refuses; change the target (remove,
  rename or fix the row, restore the table), then merge again. Equal rows added on both sides with one id keep separate
  identities: a later source change of that row is a conflict, and a later source removal never reaches the target.
  Details: [merge.md](architecture/merge.md#conflicts).
- **Cherry-pick**: `select` (as for a partial commit, names as in the source) takes only those changes; a row of a
  table the target lacks needs the table, a row linking a row new in the source needs that row
  (`incomplete_selection`).
- Every write goes through the usual checks: a merged link to a missing row is `dangling_ref`, a removal of a row the
  target still links is `in_use`; data not matching the schema is `invalid_data`.
- Refused: `job_pending` (a job in the target, or merging from a Draft with one); `upgrade_required` when the two points'
  built-in versions differ (upgrade the older side first). A merge returns at once; the builds of declared indexes are in `pending`.

```ts
await p.merge('main', { branch: 'feature', at: 'head' }, { resolve: [{ table: 'products', id: 'p1', take: 'theirs' }] });
```

---

## 5. Tables and definitions

### `createTable(branch, table, schema)` · `renameTable(branch, table, to, { expect? })` · `deleteTable(branch, table, { expect? })`
Tables are versioned like rows: creating, renaming, deleting is a Draft change. `expect`: the table document's version
(below); another one is `conflict`, checked first. A `project:<name>` given as a table is `not_found`. `createTable` returns at once; its
declared indexes build in jobs named in `pending`. `deleteTable` is refused when some schema links to the table (even with no rows), or another table
reads it backwards in a formula; table references to it apply their removal policy (§11). Renaming or deleting a table
is `job_pending` while a job is unfinished. A table rename rewrites the `to` of every link to it, in every table and
definition (used or not, local `$defs` included), and the formula expressions that read it.

### `tables(at, { host? }) → string[]` · `schema(at, table, { bundle? }) → { name, schema, version }`
`tables` lists the tables at the point by name; `host:` tables only with `host: true` (§1 Host tables). Both take
their options when the read starts: changing the object while it runs changes nothing.
`schema` returns the table's document (`schema`) as stored: as written, plus a stable `x-id` on every node and an `x-order` on every
object (its member names in order; members missing from it go last), both added by the engine from creation and kept by
every save. A `$ref` stays as written. `createTable` refuses a document carrying any `x-id` (`invalid_data`): ids are
issued by the engine (a project seed and a package keep theirs). A row is an object: a table whose resolved root is not
`type: 'object'` (`{ type: 'integer' }`, `{ type: ['object', 'null'] }`) is `invalid_data` at `createTable` and at every
save that would make it so (`setSchema`, `patchSchema`, `migrate`, the save of a definition that is a table's root).

**Versions.** `version` is the document's own token: every save that changes the document changes it; a rename, a
commit, a fork, a migration step logged on the table by a change of a definition it uses keep it. A save, rename or
delete given `{ expect: version }` is refused `conflict` when the document changed since that read, so two editors of one
document cannot lose each other's change: the second save, made from the older read, would derive a removal of the
field the first added.

`bundle: true` returns the document plus, in `$defs`, every project and built-in definition it reaches (also through
others), each as an entry whose `$id` is the ref (`"builtin:File"`). A use with arguments, and every use of a kind
(below), points at an entry of its own binding (`<ref>?<hash>`) holding the node those arguments make, and carries no
`x-with`. A plain JSON Schema validator (extension keywords ignored, e.g. Ajv `strict: false`) given only the bundle
checks a row's shape as the engine does at that point (the engine fills files and drops system fields before
validating; a row as `get` shows it validates too). It does not check what lies outside the row: a link to a missing
row passes it and is `dangling_ref` in the engine.

### Dialect
A row schema is JSON Schema, applied as written: the engine adds no `required` and no `additionalProperties: false`,
so an object without `additionalProperties: false` accepts extra members, and a member left out of `required` may be
absent. The schema builder closes every object and lists every member but the optional ones as required. Also:
- **optional members**: a property left out of `required` may be absent; absent differs from null;
- **nullable**: `{ "type": ["string", "null"] }` (any type);
- **unions**: `{ "oneOf": [arm, …] }` (arms of different kinds, or closed objects told apart by a tag `{ "const": "<name>" }`);
- **dictionaries**: `{ "type": "object", "additionalProperties": <schema> }`;
- **constraints**: `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `pattern`,
  `enum`, `minItems`, `maxItems`;
- **the engine's own keywords**: `x-id`, `x-order` (§5 `schema`), `x-indexes` on the root (§8), `x-with`, `x-param`,
  `x-params` (below). Any other `x-` keyword written in a table's or a definition's document is `invalid_data`.

Every write is checked against all of them (`invalid_data`, naming the rows). A link, a reference, a formula, a file or
a system field inside a union arm, a dictionary value or a recursive entry is `unsupported`, also through a definition
used there. `anyOf`, `allOf` and `not` are checked by the validator but not walked by the engine: a `project:` or
`builtin:` ref inside one does not resolve (`invalid_data`), so no definition, link, formula or file can be used there.

### Definitions and `$ref`
Definitions are addressed by bare name in their methods: `createDefinition(branch, name, schema)` (or
`createDefinition(branch, { name, schema })`) adds a named schema; `deleteDefinition(branch, name, { expect? })` is
`in_use` while a table or definition uses it (`subjects` = those, as `{ table }`); `definition(at, name)` →
`{ name, schema, version }` (a built-in by `builtin:<name>`; `not_found`); `definitions(at)` → that shape for every
definition, built-ins and kinds included (named `builtin:<name>`), by catalog id. `project:<name>` appears only inside documents
(`$ref`) and in catalog-wide outputs (`diff`, selections, `subjects`, `history`, a dry save's `schemas`). Definitions are versioned like tables (a Draft change, committed or reverted; an old revision and a fork from it keep the definition they had). In `diff` and in a selection a definition appears as table
`project:<name>` (a built-in as `builtin:<name>`).

A `$ref` names a target in one of three scopes, equal everywhere (links, formulas, files, references, indexes and
queries work through each; not inside a union arm or a dictionary value):
- **local** `#/$defs/<name>`: an entry of `$defs` in the document the ref is in (inside a definition: that
  definition's own `$defs`); a `$defs` name may not contain `?` or start with `builtin:` or `project:` (the bundle's
  names; `invalid_data` naming its pointer);
- **project** `project:<name>`;
- **built-in** `builtin:<name>`: a document a plugin ships (`builtin:File`, the system fields, §13–§14) or a **kind**,
  a built-in whose node the plugin's code makes from the use's arguments: `builtin:Link`, `builtin:LinkPair`,
  `builtin:TableRef`, `builtin:FieldRef` (§11), `builtin:Formula` (§12).

An unknown ref is `dangling_ref` (`subjects`: the ref as `{ table }`). Rows are validated, and plugins see formulas, links and files inside, through the
definition as it is at that point.

**A `$ref` replaces its node.** Beside `$ref` a node may carry only `x-with` (its arguments), `title`, `description`
and the engine's `x-id`, `x-order`; anything else (`type`, `default`, a constraint, `readOnly`) is `invalid_data`, for
every scope. The type, the default and the plugin's meaning come from the definition and the arguments. There are no
short forms: links, references and formulas are written only as uses of their kinds (`{ "type": "string", "x-link":
"authors" }` is `invalid_data`).

```json
{ "type": "object", "additionalProperties": false, "required": ["author", "price", "cover"],
  "properties": {
    "author": { "$ref": "builtin:Link", "title": "Author", "x-with": { "to": "authors" } },
    "price":  { "$ref": "project:Money", "x-with": { "currency": { "type": "string", "enum": ["EUR"] } } },
    "cover":  { "$ref": "builtin:File", "description": "Front cover" } } }
```

**Recursion**: a local entry may use itself (a tree, validated at any depth); a link, reference, formula, file or system
field inside such an entry is `unsupported`, also one reached through a shared definition used there (naming its place,
e.g. `project:Pick/properties/p`; a definition change that would put one there too); a definition holding a recursive local ref is `unsupported`; definitions using each other in a cycle are
`invalid_data`. A schema save changes the rows at every depth of the recursion (a field of the entry added, removed, cast
or renamed in every node; also in an entry used inside it); moving the field the recursion goes through, or a field inside
two nested recursions, is `unsupported`.

**Parameters.** A definition declares its parameters in `x-params`, an object schema: `properties` (name → what the
argument is) and `required`. A use gives the arguments in `x-with`; an argument not declared, a required one missing, or
one that does not fit its declaration is `invalid_data`; `x-with` on a definition without parameters too.
- **Slot** (`"x-slot": true`): the argument is a schema. A project or local definition marks the node it replaces with
  `"x-param": "<name>"`; the argument is a scalar schema of `type`, `const`, `default` and constraints. Every `x-param`
  must be declared and every declared slot used (`invalid_data`). A slot not in `required` may be left out: the
  definition's own node applies. A project definition declares slots only (a value parameter is `unsupported`).
- **Value** (any other property schema): a plain value, its `default` applied when it is left out. Only kinds take
  value parameters (`to`, `nullable`, `expression`, …).

```json
{ "type": "object", "additionalProperties": false, "required": ["amount", "currency"],
  "x-params": { "properties": { "currency": { "x-slot": true } } },
  "properties": {
    "amount":   { "type": "number" },
    "currency": { "type": "string", "x-param": "currency" } } }
```

That is `project:Money`; a table uses it with and without the argument:

```json
{ "type": "object", "additionalProperties": false, "required": ["price", "listPrice"],
  "properties": {
    "price":     { "$ref": "project:Money", "x-with": { "currency": { "type": "string", "enum": ["EUR"] } } },
    "listPrice": { "$ref": "project:Money" } } }
```

Two uses with different arguments validate differently; the field keeps its identity when its argument changes;
changing an argument is a schema save of the using table (rows that do not fit: `invalid_data`).

A definition changes only by migration (§6): `{ op, definition: name, path, … }` or a document save,
`setDefinition(branch, name, document)` or `patchDefinition(branch, name, patch)`; the same migration rewrites the rows of every table at every place that uses it (also
through another definition); refusals as for tables (`cast_failed` names rows of every table).

### Built-ins and `upgrade(branch, { wait? }) → Operation`
Every new project gets the built-ins of the engine's plugins as its first revision (`revisions` lists it; a full revert
keeps them). A built-in is read-only: a document save (also a dry one) or migration op on it is `unsupported`. Each carries
`"x-definition": { "version": n }`; a revision and a fork keep the version they were written with, and reads, diff,
history and the bundle of that point use it.

When the engine runs plugins of a newer release, a row write into a table that uses a built-in at another version (put,
putMany, patchMany, a schema save, a partial commit or revert of a field, a merge's rows) is `upgrade_required`
(`subjects` = `{ table: 'builtin:<name>' }`) until `upgrade(branch)`: one migration job that saves the newer built-in into
the Draft and adds its new fields at every place that uses it (with their defaults), logged as the step
`builtin:<name>@<version>` on the built-in and every using table. Commit it like any migration (a merge from a Head sees
it only then); commit and revert are not refused. Other branches and committed revisions are untouched; each branch
upgrades on its own; two branches upgraded apart from the same version merge without conflict. An engine of an older
release must be closed before a newer one upgrades the database. All built-ins that changed go into one migration job
(their documents saved together, the step named `builtin:<a>@<n> builtin:<b>@<m>`); `result` is its `MigrateResult`. With
nothing left to upgrade it returns `{ done: true }` with no `job`, also under a request id: a retry of a completed
upgrade is done.

**Kinds** are not catalog rows: they are not seeded, exported or upgraded, and their meaning is the engine's.
`definition(at, 'builtin:Link')` and `definitions(at)` show each read-only with its parameters, so a client can draw a
form; `setDefinition` of one is `unsupported`:

```json
{ "name": "builtin:Link", "version": "1",
  "schema": { "x-definition": { "version": 1, "kind": true },
              "x-params": { "required": ["to"], "properties": {
                "to":       { "type": "string", "minLength": 1 },
                "nullable": { "type": "boolean", "default": false },
                "onRemove": { "enum": ["restrict", "clear", "remove-item"], "default": "restrict" },
                "default":  { "anyOf": [{ "type": "string" }, { "type": "null" }] } } } } }
```

A built-in's version, kind or document, changes only when the shape of the data it stores changes. A new optional
parameter changes no version.

---

## 6. Schema changes

A Draft holds **one migration** until commit or revert. Ops and document saves are two fronts of it.

### `setSchema(branch, table, document, opts?) → Operation<MigrateResult>`
Saves a whole edited schema of a table (a definition's: `setDefinition`; `project:<name>` here is `not_found`). With
`expect` (the version `schema()` read) the save is refused `conflict` when the document changed since: checked when the
save is enqueued and again when its job starts. The engine
compares the Draft's schema with the document **by node identity**:
- **Identity.** A node with an `x-id` is that node. A node without one is the Draft's node at the same place (the same
  member name or step under the same parent node) when that node's id is not given to another node of the document and
  the kinds are compatible (the same type, or string ↔ number/integer; a definition's `$ref` the same ref; a kind's use
  compared by the node it stands for, so a plain `string` written anew as a `builtin:Link` is the same field, its
  values encoded); otherwise it is new. An unchanged document can be saved without ids: it keeps every value and
  derives no op. To rename a field and keep its values, keep its id.
- same id at another key or place = a rename or move (values move with it; outer moves first; a renamed member keeps its
  place in `x-order` and `required`); formulas and links follow. **A rename needs the id**: a read-back document
  (`schema(at, table)`, `s.edit`), a patch `move` or a `move` op. Written without ids, `{ name }` instead of `{ title }`
  is a removal of `title` and a new `name`: a `title` written in this Draft and not committed is a loss
  (`data_loss` without `allowLoss`), and the committed values are gone from the Draft;
- an id gone = a removal;
- a new node: a required one gets its `default`, else the empty value of its type, in every row; an optional one leaves
  rows without it;
- string ↔ number/integer type change = a cast (also of an id-free node at the same place);
- everything else (nullable, required, constraints, enum, union arms, local `$defs`, `x-order`, `x-indexes`) changes the
  schema only, and every row is validated against it (`invalid_data` names rows, nothing changes).

`x-id`s are issued only by the engine: a node may carry only an `x-id` that exists in the Draft's current schema of that
table or definition; any other (invented, or of a field removed earlier in this Draft) is `invalid_data` naming it. An id
given to two nodes is `invalid_data`. A save that swaps two field names is `unsupported`. A document save may follow a
migration in the same Draft (it continues from the Draft's schema; the Draft shows Head → latest document); `migrate`
after it is `migration_pending`. A save that changes nothing (a document equal to the stored one, or `migrate([])`)
starts no job: it returns `{ done: true }` with no `job` and an empty report (`schemas: {}`; `ops`, `changed`,
`failing`, `loss` empty), logs no step, holds no migration and leaves the Draft's version.

**Same name, new meaning.** An id-free node keeps the values of the node it replaces: a `price` in euros written anew as
a `price` in cents keeps the euro values. The preview (`dry`) shows no op for it. To start such a field afresh, remove
it (an op, or a save without it), then add it in a later save.

**Local `$defs`**: a save that adds, removes, renames, moves or casts a field inside a local entry migrates the rows at
every place the document uses it, in one migration (a migration op's path does not reach inside).

### `setDefinition(branch, name, document, opts?)` · `setDefinition(branch, { name, schema, expect? }, opts?) → Operation<MigrateResult>`
The whole document of definition `name` (bare), saved as `setSchema` saves a table's: the same derivation by `x-id`,
options (`expect`: the version `definition()` read) and refusals (`not_found` for an unknown name; a built-in's is
`unsupported`). The migration rewrites the rows of every table at every place that uses the definition (array items,
other definitions), as its ops would. Identity as in `setSchema`: a definition written anew (`s.def(...)`, no ids) keeps
the values at every use; a rename needs the stored document (`definition(at, name)`) or a `move`.

```ts
const draft = { branch: 'main', at: 'draft' } as const;
await p.setDefinition('main', s.edit(await p.definition(draft, 'Address'), (d) => d.move('street', 'line')));
// street → line in every customer's home and past[]; refused (conflict) if Address changed since the read
```

### `patchDefinition(branch, name, patch[], opts?) → Operation<MigrateResult>`
A JSON Patch to the Draft's document of definition `name`, saved as `setDefinition`; the patch as in `patchSchema`.

### `patchSchema(branch, table, patch[], opts?) → Operation<MigrateResult>`
Applies a JSON Patch to the Draft's schema, then saves it as `setSchema`. Operations `add`, `remove`, `replace`, `move`
(RFC 6902; `copy`, `test` are `unsupported`); pointers RFC 6901 (`/properties/price/type`; `~1` = `/`, `~0` = `~`). A
patch that cannot apply (missing path, index out of bounds or with a leading zero, missing `value`, a move into itself) is
`invalid_data`.

```ts
await p.patchSchema('main', 'products', [{ op: 'move', from: '/properties/qty', path: '/properties/stock' }]);
```

### `migrate(branch, ops[], opts?) → Operation<MigrateResult>`
Applies ops to the schemas and all rows of the Draft at once (a job when it changes rows). An op names a `table` or a
`definition`:

| Op | Shape |
|---|---|
| add | `{ op: 'add', path, schema, default? }` (`schema` may be a use, `{ "$ref": "builtin:Link", "x-with": … }`; `default` absent: the node's own `default`, else the empty value of its type) |
| remove | `{ op: 'remove', path }` |
| move | `{ op: 'move', path, to }` (a rename; inside an array item it stays in the same item) |
| cast | `{ op: 'cast', path, to: 'number' \| 'string', else? }` (`else`: a value that cannot convert becomes it) |

Everything that changes the schema and keeps the data (nullable, constraints, enum, union arms, a kind's arguments) is a
document save. Another op, or a cast to anything but `number` or `string` (a system field, a file, any schema), is
`unsupported`. A cast at a `$ref` is `unsupported` too, except at a kind whose type is a slot: at a `builtin:Formula`
it changes `x-with.result.type` (a `default` there becomes the empty value of the new type). A field becomes a system
field or a file, or stops being one, by remove and add.

**Paths** are lists of keys; `'*'` = every element of that array or every value of that dictionary:
`['variants', '*', 'price']` (nested `'*'` allowed; an empty array stays empty); `['rates', '*']` casts every value of a
dictionary (a document derives no op below `*`: such a cast is an op). A `path` (and a move's `to`) that is not a
list of names, such as `'title'`, is `invalid_data` before anything is read. A path into a union arm is `not_found`;
a path into a `$ref`, and a move out of or into an array item or dictionary value, are `unsupported`.

**Casts**: `"2.5"` → 2.5, 3.5 → `"3.5"`; `null` stays null, absent stays absent; the field keeps its place and a
`default` becomes `0` / `""`. A value that cannot convert refuses the whole migration with `cast_failed` naming the rows
(also one written while the migration job ran), unless `else` is given or `cast: 'lenient'`.

**Validation**: every row the migration leaves is checked against the new schema; rows a narrowing makes invalid (null
where null is gone, a value outside a new bound or enum, a value of a removed arm) refuse the whole migration with
`invalid_data`, `subjects` = exactly those (the first ones, [Limits](#limits)). Old revisions keep their old schema and data.

Refusals: `migration_pending` (another migration in the Draft); `job_pending` (a migration job still queued or running;
a migration or save while a `patchMany` or `removeMany` job is unfinished, also a dry one); `in_use` (removing a field an
`x-indexes` entry names, `{ table }`, or a formula reads, `{ table, path }`); `not_found`; `unsupported`; plugin refusals (§11–§14).
While a migration job runs, row writes and `createTable` go on (rows are replayed into it).

A refusal found by the job (`cast_failed`, `invalid_data`, `data_loss`, a refused replay), not by the checks before it,
leaves that job in `jobs(branch, { finished: true })` with `state: 'failed'` and the refusal as its `error`, also for a
waited `setSchema` that threw it. The Draft is unchanged.

### Save options (`SaveOptions`)
- `wait`: as for every job.
- `dry: true`: below.
- `expect`: the document's version as read (§5); another one is `conflict`, before any other refusal.
- `cast: 'lenient'`: a value a cast cannot convert becomes the node's default (else the empty value of the new type).
- `allowLoss: true`: consent to erase values written in this Draft and not committed. Without it, a step that erases such a
  value (a `remove`, a cast that puts `else` or the lenient value in place of a value it cannot convert, a node becoming
  a formula) is `data_loss` naming the rows. Committed values are never a loss (the Head keeps them). A value moved and
  then removed in one step is a loss whenever its row has a Draft version, also when the value is committed: Head is
  compared at the new path, where it holds nothing.

### Dry run: `{ dry: true }` → `result: MigrateResult`
A save with `dry: true` runs the same migration and rolls it back (a dry job). Its `result` is `{ schemas, ops, changed,
failing, loss? }`, the report a real save returns too (there `failing` is empty: a row that fails refuses the save): the new
schema (as written) of every table and definition (`project:<name>`) it changes; the ops it runs (for a document: the
derived ops); `changed[i]` = rows op `i` changes (a schema-only op changes 0; a row counts once per op); `failing` = the
rows that would refuse it (cast, validation, a refused replay), up to a cap ([Limits](#limits)); `loss[i]` = uncommitted
rows op `i` erases (one more entry for the formula markers when they lose any). Nothing is written; the Draft stays
free for a migration. Refused like the save otherwise. A dry run reports losses instead of needing consent
(`allowLoss` is ignored). It waits like any job: with `wait: false` it returns `{ job, done: false }` at once, and the
report is `job(id).result` once done.

### Migration log
Every saved step is logged on the table (and definition): `{ g, ops, loss? }` with the ops as the rows took them, node
ids, reference conversions and `derived` markers. `g` is an opaque id of the step, the same on every table one step
changes; `loss` counts the rows whose pending values the step erased with consent (`allowLoss`). `encode`
(`{ op: 'encode', path, target }`) converts the references at `path` from names to the stored identities of rows of the
table whose uid is `target`; `decode` (`{ op: 'decode', path }`) converts them back to names. `derived`
(`{ op: 'derived', path, on, was? }`): a field became (`on: true`) or stopped being a formula; `was` is its use as
written. Ops, the dry-run report, `history` and `compare` carry
nodes as written: an `add` of a link holds its use, never the node it stands for; an op inside a recursive local definition also
carries `under` (the length of the path where the recursion starts) and `every` (its steps, repeated at any depth).
Table `history` returns it as `log`; `compare` returns it as `steps` (§9); merge replays it. A package holds no log:
`apply` derives its steps from the delivered and the target's schemas (§15).

---

## 7. Rows

### `put(branch, table, id, data, { expect? })` · `putMany(branch, table, rows[])`
Creates or replaces by id; with `expect: null`, creates only (below). Data is validated against the Draft's schema (`invalid_data`) and passes through every
plugin. `putMany` takes `{ id, data, expect? }` per row, at most a capped number of rows ([Limits](#limits), else
`too_large`; more go through an import). A put equal to the row (also one from an earlier revision)
writes nothing: its version stays, as with an equal `patch`. It still counts as a Draft write: the Draft's `version`
moves, so a caller holding that version as `expectDraft` (§17) gets `conflict` on its next call though nothing changed.

### `rename(branch, table, id, to, { expect? })` · `remove(branch, table, id, { expect? })`
A rename changes the id; the row stays the same row (diff shows `renamedFrom`; links follow). A removal applies the
removal policies of references to it (§11).

### `get(at, table, id) → ReadRow | null` · `list(at, table, { after?, limit? }) → Page<ReadRow>`
`ReadRow = { id, data, version, createdAt, updatedAt, note? }` (`version` always set on a read). `data` is typed
`unknown`: a read is not typed by the table's schema (a builder type such as `s.Infer` applies only with a cast). `createdAt`: when the
row was first written; `updatedAt`: when its data last changed (a rename or an edit back changes neither); UTC ISO text
(`2026-12-22T09:30:00.000Z`), so text order is time order. Every row read has them (`get`, `list`, `query`, `search`,
`find`'s `Found`), whatever the schema declares: they are the values `builtin:createdAt` / `builtin:updatedAt` fields
show (§14). `list` in id order; `after` = the page's `next`.

### Versions and `expect`
`get`, `list`, `query` return each row's `version` (opaque; it also covers the ids its links show, so it changes when a
linked row is renamed). With `expect`, a write is refused `conflict` if the row's version in the Draft differs, also
when a link it showed now names another row. Without `expect` the last write wins. Last write wins applies to a row
that exists; of two concurrent creates of one new id, one gets `conflict`, and its retry replaces. This holds for `put`
and `putMany`; a `batch` locks the whole Draft, so two batches run one after the other and the last wins.

**Create only.** `expect: null` on `put`, on a `putMany` row and on a `batch` put means the row must not exist: if it
does, the call is refused `exists` (`subjects` = those rows; checked after the versions, so a call with a stale version
too is `conflict`), and nothing is written. Of two concurrent creates of one new id with `put` or `putMany`, one still
gets `conflict` (as above), and its retry gets `exists`; two batches run one after the other, so the second gets
`exists`. A removed row's id may be created again. A job (a migration, a `patchMany`)
keeps the version of every row it does not write, also a row edited in the Draft; a migration writes only the rows it
changes (a row it leaves as it was keeps its version, also a committed one in a table it changes).

### `patch(branch, table, id, patch[], { expect? })`
Applies a JSON Patch to the row's data and writes the result exactly as a `put` of the patched row would (validation,
links, formulas, notes, `expect`). A patch that changes nothing writes nothing (`updatedAt` stays).
- Operations `add`, `remove`, `replace`, `move` (RFC 6902; `copy`, `test` `unsupported`: use `expect`). Pointers into the
  data as `get` shows it; `""` = the whole row; `-` only to add at the end.
- Operations apply in order to the row as stored: a link the patch does not touch keeps its row whatever was renamed
  meanwhile. The branch is locked for the call, so two patches of different fields of one row both land.
- `invalid_data` (naming the row; nothing written): a missing path, an index out of bounds or with a leading zero, a
  missing `value` or `from`, a pointer not starting with `/` or with a bad `~` escape, `__proto__`, removing the whole
  row, moving a value into itself.
- `unsupported` (naming the path): a target (`path`, and `from` of `move`) at or below a formula field or a system field
  (or an object made only of system fields); a place below a link pair (set it whole); a `move` whose source or target
  holds or sits inside a link, a table or field reference, a file or a system field; a value holding a field reference
  (use `put`; removing one works); changing the field `of` names while the row holds a field reference.
- Allowed: replacing a whole object above computed fields (`replace /lines`, `replace ""`: computed values are
  recomputed); file members (only `fileId` is the client's).

### `patchMany(branch, table, rows, patch[], { wait? })` · `removeMany(branch, table, rows, { wait? }) → Operation`
`rows: RowSet` = `{ ids: [...] }` (capped, [Limits](#limits); an id no row holds is `not_found`, nothing written) or `{ where }` (the query
language, link filters included; `{}` = every row). Selected rows up to the inline limit ([Limits](#limits)) are changed inside the call (no `job`);
more run as a job of the method's kind (reads show the old rows until it switches). To set one field of every row, patch it:
`patchMany(b, t, { where }, [{ op: 'replace', path: '/price', value: 0 }])`. Both sizes behave the same: one
patch per row; an operation failing on any row refuses the whole call naming the row (the job fails, the Draft is
unchanged); rows recomputed because others changed are not patched again. A filter a big table would refuse goes to the
job instead. `result: { rows }`: the rows written, changed or removed (a selected row the patch leaves as it was is not
counted), in the call or by the job. Removal: all selected rows are removed first, then the policies run on the rows that stay (rows that link
each other go together; `restrict` refuses naming the referrer; `clear` and `remove-item` repair each referrer once;
more repairs than [Limits](#limits) allows is `too_large`). Both are `job_pending` while a migration job is queued or running.

### `copy(branch, table, id, to, { expect? })`
`expect`: the source row's version (`conflict` when it changed since). A new row `to` (own identity, history and `createdAt`; diff shows `added`) with the stored data of `id`. Links and
references point at the same rows (both follow later renames); formulas are recomputed (backward counts go up by one);
files keep their `fileId` and state (an uploaded file stays uploaded, held once by the project; a pending one is pending
in both and uploaded per row). `to` taken = `exists`; no source = `not_found`.

### `batch(branch, [{ table, put?, remove? }])`
Puts and removals of several tables as one unit in one transaction. Every `expect` is checked first; the puts are written
together (they may link each other in any order; formulas see the whole batch); then the removals are made and their
policies run on the rows that stay (a put that links a removed row is `dangling_ref`). Any refusal leaves nothing. A row
given twice (also as put and removal) is `exists` (`subjects`: the first such row, `{ table, id }`), checked after the versions; more rows than [Limits](#limits) allows is `too_large`, checked first (use import); an id to remove
that no row holds is `not_found`, checked before the puts (a put's own refusals come after it).

### Request ids and these methods
`patch`, `patchMany`, `removeMany`, `copy`, `count`, `batch` go through the host's hook (`op` = the method name) and
take a request id and `expectDraft` like every write (`count` as a read: a request id on it is `unsupported`); `wait` is not
part of a call's identity.

### Notes
`get`/`list` return a row's `note` when it has one: side values a plugin keeps, versioned with the row. Formulas write
`{ "x-formula": { "errors": [...] } }` (§12). The note is rebuilt on every write; no error, no note. A row whose only
change is its note is a changed row: `diff` lists it (`modified: false` when its data is equal), history shows it, a
partial commit can select it and checks it.

---

## 8. Queries, search, indexes

### `query(at, table, { where?, orderBy?, take?, after? }) → Page<ReadRow>`
The query language of `@revisium/prisma-pg-json` over four fields: `data` (the row), `id`, `createdAt` and `updatedAt`
(strings: the row's times, as `ReadRow` shows them).
- `where`: `{ data: { path, <filter> } }` with nested paths (`'specs.weight'` or `['specs', 'weight']`), array wildcards
  and indices (`'tags[*].name'`, `'items[0]'`, `'items[-1]'`); `equals`, `not`, `gt`/`gte`/`lt`/`lte`, `in`/`notIn`,
  `string_contains`/`string_starts_with`/`string_ends_with` (`mode: 'insensitive'`), `array_contains`, full-text `search`
  (`searchLanguage`, `searchType: 'plain' | 'phrase' | 'prefix'`, `searchIn`; path `''` = whole row); `{ id: { startsWith } }`;
  `AND`/`OR`/`NOT`. Comparisons are type-strict (`'7'` ≠ `7`). Formula values are ordinary fields.
- **Row times**: `{ createdAt: <string filter> }`, `{ updatedAt: … }` with the operators of a string field (`equals`, `gt`/
  `gte`/`lt`/`lte`, `in`, `startsWith`, …; also inside `AND`/`OR`/`NOT` and in bulk filters, not in `find`'s `where`);
  sorted by `{ createdAt: 'asc' | 'desc' }`. A big table needs an index for them like for any field: an `x-indexes` entry
  names a time by its name, `{ "fields": ["createdAt"] }` or `{ "fields": [["kind"], "updatedAt"] }`.
- `orderBy`: one or a list of `{ data: { path, direction, aggregation? } }`. Order follows the table schema at that
  point: number → numeric; else text by code point of its first characters ([Limits](#limits)); a nullable field sorts by its type, a
  union by its one non-null type, else as text; a dictionary value by `'rates.usd'`. `aggregation` (`min`/`max`/`avg`/
  `first`/`last`) sorts by a value over an array. Nulls last ascending, first descending. Ties by `id` in the direction
  of the last sort (ascending without sort).
- `take` default in [Limits](#limits) (the query dialect's page size; `limit` elsewhere). `after` = the page's `next` (the id of its last
  row): the next page starts after that row's sort position (nulls included); `not_found` if that row is not seen at
  `at`.
- **Link fields** compare ids as at that point: `equals`, `in`, `not`, `notIn` and null tests (also inside
  `AND`/`OR`/`NOT`; an unknown id matches nothing); a pair by whole value `{ table, row }`. Any other operator, a path
  below a pair or into a link array is `unsupported`. Sorting by a scalar link sorts by the linked row's id, as the only
  sort key (else `unsupported`), both directions, paged by `after`. Full-text `search` sees stored values: a link is not
  found by its id.
- **System fields** (`createdAt`, `updatedAt`, `id`) filter by `equals`, `not`, `gt`/`gte`/`lt`/`lte` and sort as the
  text they show, which is time order (also nested, inside `AND`/`OR`/`NOT`, in bulk filters, `x-indexes` entries and
  `ensureIndex`). Any other operator on them,
  anything on `builtin:version`, a condition inside one or on an object holding one is `unsupported`.
- `unsupported`, before any statement: a key other than `data`, `id`, `createdAt` and `updatedAt` (also inside
  `AND`/`OR`/`NOT` and in a bulk filter; `find` takes `data` and `id` only), a sort direction other than `asc`/`desc`, a path that does not parse, an aggregation over a value that
  is no array, a query the library cannot build (an unknown aggregation too). Big tables: below.

### `count(at, table, { where?, upTo? }) → number`
The exact number of rows `query(at, table, { where })` would list; admitted as a query (`scan_refused` on a big table no
ready index serves; a count takes no sort, so one range alone is served, below). `upTo`: stops at `upTo + 1` (a footer's
"10,000+"). Without `upTo` a count reads every row in its range: its cost grows with the range (measured on an ordered
index: 10k rows 64–81 ms, 100k about 0.65 s, 1M 6.5 s).

### `search(at, text, { tables?, host?, after?, limit? }) → Page<Hit>`
Rows whose string and number **values** contain all the words of `text` (whole words, any case; keys, link targets' ids
and system fields are not searched; formula values are). Each `Hit` is the row as `get` returns it (`note` included) with its `table`,
ordered by table name, then id. `limit` default in [Limits](#limits); `next` is a cursor for `after`, absent on the last page.
`tables` narrows (an unknown name is `not_found`; a `host:` table may be named); default every table but the `host:` ones
(with `host: true`: every table). No ranking, prefixes, fuzzy matching or languages.
Admission: a table is searched through its `{ "kind": "search" }` index when ready; tables without one are read whole
while they hold at most `scanLimit` versions together. Otherwise `scan_refused`, naming those tables (most versions
first) with `declare { "kind": "search" } in x-indexes` or `building (job 12)`. Words matching more than `scanLimit`
versions (any revision or branch of those tables counts) are `scan_refused` too: add a word or narrow `tables`.
Limit: search counts every version of a table, also those an unfinished job holds above the Draft, where a query
counts up to each branch's Draft; so while a job rewrites a table, a search of it may be `scan_refused` where a query
is not.

### `find(at, definition, { where?, tables?, after?, limit? }) → Page<Found>`
Every value of one definition in every table at the point: `Found = { table, id, version, path, value }`. `definition`
is a built-in by its ref (`builtin:File`) or a project definition by its bare name, as in `setDefinition` (`Money`;
its ref `project:Money` is taken too).

```ts
await p.find(at, 'builtin:File', { where: { data: { path: 'status', equals: 'pending' } } });
// { items: [{ table: 'posts', id: 'p1', version: '…', path: ['gallery', '0'], value: { fileId: 'sand', status: 'pending', … } }, …], next: '…' }
```

- **Places:** every place a table's schema uses the definition, also through another definition (`Price` holding two
  `Money`), inside nested objects, arrays (each item is a value of its own: `['gallery', '1']`), dictionary values and a
  recursive local entry at any depth (`['root', 'next', '0', 'cost']`). Not inside a union arm. `path` is the value's
  place in the row; `version` is the row's, for `patch` with `expect`.
- **Values** read as `get` reads them (links by the id at that point).
- **Order:** table name, then row id, then path (segment by segment, array indexes as numbers). `limit` default in [Limits](#limits);
  `next` runs across tables.
- **`where`:** the query language of `query` with the value as `data` (`{ data: { path: 'amount', gte: 10 } }`,
  `AND`/`OR`/`NOT`); a form the library cannot build is `unsupported`.
- **`tables`** narrows (an unknown name is `not_found`). An unknown definition is `not_found`; one no table uses gives an
  empty page. An old revision reads through `at`, like every read.
- **Admission:** no index serves `find`: the tables that use the definition are read whole while they hold at most
  `scanLimit` versions together (as `search` without its index). Otherwise `scan_refused`, naming those tables
  (`subjects`); narrow `tables`. A big project would need an index of the definition's uses (one entry per value:
  table, row, path and the value's fields), kept by every row write; not built.

### Declared indexes: `x-indexes`
At a table schema's root (not in a definition or a nested node):

```json
"x-indexes": [ { "fields": [["category"], ["price"]] }, { "fields": [["tags", "*"]] }, { "kind": "search" } ]
```

- An entry lists 1 to 3 fields ([Limits](#limits)), each a row's time by its name (`"createdAt"`, `"updatedAt"`) or a path as a list of names, `"*"` for array items (at most one array path per entry,
  and then alone). A field must exist (else `dangling_ref`) and be a string, number, integer, boolean or link. An
  unknown member is `unsupported`.
- `{ "kind": "search" }` (that member alone) declares the full-text index for `search`.
- Entries follow field moves and renames of the same save; removing a field an entry names is `in_use` (`{ table }`; the message
  names the entry), unless the entry goes too.
- Declaring is a schema save (`createTable`, `setSchema`/`patchSchema`, a merge). The index is built by a job of kind
  `index`, listed in `jobs()` while it runs; it cannot be cancelled and blocks nothing (other jobs wait for it). No call
  waits for it: a save (once its own job has ended), `createTable` and a merge name the index jobs in `pending`.
- A revert (whole, a selection, a change set dropped with revert) that removes a table created in the Draft drops its
  indexes; its index job, if still queued, builds nothing.
- Keys index the first characters of a text value ([Limits](#limits)) (code-point order) and a number as a float.

### `indexes(at, table) → IndexInfo[]`
The table's `x-indexes` entries, then the index every link field has that no entry declares (`implicit: true`). Each
with `state: 'ready' | 'building' | 'failed'` and `job`: the id of the `index` job that builds it (or built it; a
`failed` state is that job's failure).

```ts
type IndexInfo = { state: 'ready' | 'building' | 'failed'; job?: string } & (
  | { kind: 'search' }                           // the search entry: no fields
  | { fields: string[][]; implicit?: true }      // an ordered or set entry, or a link field's own index
);
```

Every field is a path: `["specs", "weight"]`, `["tags", "*"]`, and a row time as `["createdAt"]` (declared as
`"createdAt"`).

### `ensureIndex(table, path, kind?)` (operator tool)
An operator's tool, not part of the data model: declare indexes in the schema (`x-indexes`) instead. Unlike every other
method it takes no branch: it registers an index for that table at every branch and waits until it is built. Such an
index admits no query on a big table: only `x-indexes` entries do (`kind: 'search'` likewise keeps a full-text index
that `search` does not use for admission). `path` is a `Path` (`['specs', 'weight']`; search: `[]` = the whole row); a path with `'*'`
or an array position is `unsupported`.

### Big tables
A table with more than `scanLimit` versions (default in [Limits](#limits); old revisions and removed rows count) answers a query only
when one ready index serves it:
- equalities on an entry's leading fields (any order), then a range (`gt`/`gte`/`lt`/`lte`) with the sort on the entry's
  next field, or that sort alone; a `count` takes no sort: equalities on the leading fields, then one range on the
  next field;
- a sort by a scalar link with no `where`;
- conditions on `id` only (`equals`, `in`, `startsWith`, ranges) with no data sort.

Every declared entry that serves the query is tried, in any order of declaration: one ready entry is enough. Anything
else is `scan_refused`; the message names the entry that would serve it (the first declared, when none is ready) and its state (`needs index
{"fields":[["category"],["price"]]}: not declared` | `building (job 12)` | `failed`), or none (`OR`, `NOT`, `in`, `not`,
string matching, `mode: 'insensitive'`, `equals: null`, `array_contains`, a condition on an array path, `search`,
`aggregation`). Small tables answer every query. A bulk change's filter is never refused.

Limit: an engine instance remembers a table it once found big, and keeps refusing unserved queries on it after a
squash or purge removed versions; a new instance counts again.

---

## 9. Diff, compare, history, revisions

### `diff(from, to) → Change[]` · `diff(from, to, { summary: true }) → DiffSummary` (the quick summary)
Changes between any two points, also across branches: `{ table, id?, kind: 'added' | 'removed' | 'changed', renamedFrom?,
modified }` for tables (no `id`) and rows. Names as at `to` (at `from` when removed). `modified`: data (or schema)
differs. A table one side lacks lists the rows the other side has (all removed, or all added), none written to it
where it is gone. Unpaged: which rows and tables differ; review them with `compare`.

With `summary: true`, the counts of that list instead of it: `{ total: { added, removed, changed }, tables: { <name>:
{ added, removed, changed, table? } } }`. Rows are counted by kind per table (a renamed row is `changed`) and in total;
a table's own entry (created, deleted, schema changed, renamed; a definition `project:<name>`) is its `table` kind, not a
count; `replaced` when the name has two such entries (one table of that name went, another came). A table without changes is absent. Computed by the database: no row is listed.

### `compare(from, to, { tables?, after?, limit? }) → Page<RowChange>` (the review)
The changes of `diff`, field by field, between any two points. Net: a row edited and edited back, renamed and renamed
back, or added and removed between the points is absent.
- **Order**: write order (per range of revisions one side has: revision, then table, then row; removed rows after the
  rows of their range; a table entry before the rows its revision wrote); then the rows of the tables one side lacks, by
  table and id; stable, not by name.
- **Paging**: a page holds up to `limit` (default in [Limits](#limits)) entries and may be short, even empty, while `next` is present (a
  call examines at most 20 × `limit` candidates). `next` is a cursor for `after`. A commit between two pages of a compare
  against a Draft may move rows between pages: page between revisions for a stable walk. `tables` narrows to those tables'
  rows (an unknown table is `not_found`).
- **A row entry** `{ table, id, kind, renamedFrom?, fields, note? }`; `fields` lists **points** `{ path, before?, after?,
  origin }`, one per place whose stored value differs. Objects and dictionaries are descended to the leaves; an absent key
  has no `before` (or `after`), so absent and `null` differ; absent vs an object or array is one point holding it. Arrays
  are compared by position (an item inserted in the middle shows changes from that index on). A union value and a link
  pair are one point each. An added or removed row is one point with `path: []`. A renamed, otherwise equal row has
  `renamedFrom` and `fields: []`. Links are compared by the row they hold and shown as the id at each side's own point.
  System fields are never a point. A note-only change has `note: { before, after }` and no points. A number a JavaScript
  number cannot hold exactly is shown as its JSON text.
- **A table entry** (a definition: `project:<name>`) `{ table, kind, renamedFrom?, fields, steps?, diverged? }`: `fields`
  are the schema's points; `steps` the migration log entries `to` has after `from`; `diverged: true` when neither log
  continues the other.
- **Field renames are not changes**: when `to` continues `from`'s log, rows of `from` are first brought into `to`'s shape
  by the steps, so a row changed by a field move alone is not listed and a changed one shows the new path. If the steps
  move a field onto the path of a field they removed, that table's rows are compared as stored.
- **Origins**, for a forward compare (`from` is an ancestor point of `to`): `formula` (a formula field at `to`),
  `migration` (the steps alone produce the value: a default, a cast), `removal` (a removal policy produced it: a cleared
  link, or a dropped item and the items shifted after it), else `authored`. Derived from the states, schema and log, not
  recorded (a link cleared by hand whose target was removed later reads as `removal`). Any other direction, diverged logs
  or a table compared as stored: `unknown`.
- Cost follows the versions written between the points, not the table size.

### `history(at, table, { id?, after?, limit?, fields?, rowCounts? }) → Page<HistoryEntry>`
Newest first, along everything `at` sees: a fork's history continues into its parent up to the fork point, entries
labelled with the branch that wrote them; the Draft's changes only when `at` is the Draft (`rev: null`, `draft: true`,
`committedAt: null`). An entry names its subject as a selection: `{ table, id }` for a row, `{ table }` for the table.
- **With `id`**: one entry per change of that row (`added`, `changed`, `removed`), following it through renames (`id` as
  of that version, `renamedFrom`; `table` as named at `at`); `id` may be the row's id at `at` or an earlier one (also of a removed row).
  `fields: true` adds `changedFields: Path[]` to `changed` entries (`['price']`, `['meta', 'color']`; an array is one value). A write
  that changes nothing is no entry. Merged rows are changes of the target; a partially committed field is an entry at its
  revision, the rest of the row an entry of the Draft.
- **Without `id`**: the table's own changes (created, migrated, renamed, deleted; `table` as of that version; `fields`
  gives schema paths; `log` = the migration steps new in that version). `rowCounts: true` also lists every revision that
  wrote rows of the table with `rows` = the row versions it wrote (no `kind` when only rows changed).
- Paging: `after` = the page's `next`; `limit` default in [Limits](#limits). `not_found` for an unknown table or row. Change sets are not
  in history.

### `revision(rev) → RevisionInfo`
One committed revision by its id: `{ rev, branch, committedAt, parent, next?, forks, message?, pin? }`. `parent` as in
`revisions` (the kept revision before it on its branch, for the first the fork point, `null` for the first branch's
first); `next`: the next kept revision of its branch (absent for Head); `forks`: the names of the live branches forked
at it, by name. `not_found` for a revision squashed away, of a deleted branch, or of another project (the root's
`revision`, §2, reads any project's).

### `revisions(branch, { after?, limit? }) → Page<{ rev, committedAt, parent, pin?, message? }>`
Committed revisions, newest first, with commit time, the commit's `message` and `parent` (the revision before; for the first, the fork point;
`null` on `main`). Paged like history.

---

## 10. Jobs

**Kinds**: the method that started the job: `migrate` (also `setSchema`, `patchSchema`, `setDefinition`; a dry run is a
dry one), `upgrade`, `patchMany`, `removeMany`, `recompute` (a row change with more formula dependants than the call recomputes, [Limits](#limits)),
`revert` (a full revert), `index`, `import`, `apply`, `squash` (also a policy's run), `purge`.
The seal after a commit (`seal`) and a module's upkeep (`owner`, the audit cut) are internal, never listed.

**Lifecycle**: `state` queued → running → done, or → failed | cancelled. While it runs, `phase` names the internal
step, for display only: `start` (a worker has taken it), `scan` (its passes and replays), `sweep` (switched: the Draft
holds its result, it finishes the rest), `clean` (dropping its rows after a failure, a cancel or a dry run), `step` (a
squash or purge). A client tests `state` alone. A retry waits longer per failed try in a row, up to a cap ([Limits](#limits)). A
step kind (squash, purge, the seal, an owner's upkeep) and a job in `sweep` or `clean` never fail and retry without end;
any other job fails after its tries. Until the job switches, the Draft is the old one: every read call sees one state, all old or all new. Row writes
(put, rename, remove, `expect`, new tables) go on and are replayed into the job; a replayed row the job cannot take
fails it, naming the row. Jobs run one at a time per branch and lane, in order: the Draft lane (every kind that
changes the Draft, `purge` too), the upkeep lane (`squash`, the seal, an owner's upkeep), and index builds apart, which
neither wait for nor hold back any other job ([jobs.md](architecture/jobs.md#kinds)). A Draft job and an upkeep job of
one branch run side by side.

### `jobs(branch, { finished?, after?, limit? }) → Page<JobInfo>` · `job(id) → JobInfo`
Unfinished jobs, oldest first, paged by job id (`JobsOptions`); `finished: true`: the finished ones instead (a branch keeps
the last ones, [Limits](#limits)). `job`: one job (`not_found`). `JobInfo` is the job's operation with its details: `{ job, done,
result?, kind, dry, state, phase?, tables, progress: { pass, scanned, applied, dirty, total, eta? }, error?, retry? }`:
`tables` = the tables it rewrites, or (a recompute) leaves stale until it switches; `pass` = `k of n`; `scanned` /
`applied` / `dirty` = rows read, written, written meanwhile to replay; `total` = rows it expects to read
(an estimate, never below `scanned`); `eta` = seconds left at the rate so far; `error = { code, message, subjects }`
(`internal` for an unexpected error); `retry = { count, error }` while a step is retried: the failed tries in a row and
the last error, cleared by a passing step; `result` once done, as the call that started it returns it. `done` is `true`
only for a job that succeeded: a failed or cancelled job stays `done: false`, so a poller tests `state`.

### `waitJob(id)` · `cancelJob(id)`
`waitJob` resolves when done with its `JobInfo`; throws the job's error (`internal` included), or `cancelled`. `cancelJob` is best effort and
returns the job's `JobInfo`: queued or running before its switch, the job is cancelled and the Draft stays as it was
(`state: 'cancelled'`, or `running` in phase `clean` until its rows are dropped); past the switch, or already ended, it
finishes as it would and `state` says so. Kinds that can never be cancelled are `unsupported`: `recompute`, `index`,
`squash`, `purge`, and the unlisted upkeep kinds `seal` and `owner`.

### What an unfinished job refuses (`job_pending`)
- commit (also partial), full revert, publishing a change set, dropping one with `revert`, merge into the Draft or from it, renaming or deleting a
  table, creating or deleting a definition;
- a migration or document save while a `patchMany` or `removeMany` job is unfinished (a dry one changes no Draft and is
  not refused: its job waits its turn); a `patchMany`, `removeMany` while a
  migration job is;
- during the sweep after the switch: partial revert;
- another migration: `migration_pending`.

### Stale tables
A `recompute` that fails for good leaves its tables (and the tables reading them) stale: commit (also partial) and
publishing a change set are `stale`, `subjects` naming the tables, until a recompute succeeds (a write that needs it again)
or the Draft is fully reverted.

---

## 11. Links and references

Plugins `links` (kinds `builtin:Link`, `builtin:LinkPair`), `tableRefs` (`builtin:TableRef`), `fieldRefs`
(`builtin:FieldRef`). A reference is a use of its kind (§5), at the top level, in nested objects and in array items:

```json
{ "type": "object", "additionalProperties": false,
  "required": ["author", "editor", "owner", "tags", "source", "column"],
  "properties": {
    "author": { "$ref": "builtin:Link", "x-with": { "to": "authors" } },
    "editor": { "$ref": "builtin:Link", "x-with": { "to": "authors", "nullable": true, "onRemove": "clear" } },
    "owner":  { "$ref": "builtin:LinkPair", "x-with": { "to": ["people", "firms"] } },
    "tags":   { "type": "array",
                "items": { "$ref": "builtin:Link", "x-with": { "to": "tags", "onRemove": "remove-item" } } },
    "source": { "$ref": "builtin:TableRef", "x-with": { "default": "authors" } },
    "column": { "$ref": "builtin:FieldRef", "x-with": { "of": "source" } } } }
```

| Kind | Own parameters | The value |
|---|---|---|
| `builtin:Link` | `to`: a table, required | a row's id (string) |
| `builtin:LinkPair` | `to`: one or more tables, required | `{ "table", "row" }`: a row of one of them (a pair also with one table) |
| `builtin:TableRef` | — | a table's name |
| `builtin:FieldRef` | `of`: the row's top-level `builtin:TableRef` field, required | a field's path (`"billing.city"`, `"tags[]"`) in the table that field names |

Every kind also takes `nullable` (default `false`: null admitted only when `true`), `onRemove` (`restrict` \| `clear` \|
`remove-item`, default `restrict`) and `default` (a value of the field; `null` only with `nullable`, else
`invalid_data`). There is no other way to write a reference.

Clients write and read ids; the engine keeps the row's identity: a rename of the row (or its table) writes nothing else,
reads show the current id, an old revision the id of that time. A bare id always means the row holding it now (a name
shaped like a uuid is a name).

**Targets and defaults**: a `to` naming no table is `dangling_ref` at schema save; so is a non-null `default` that names
no row (a pair's: or a table it does not list). A required link or table reference added to a table with rows takes its
`default` in every row. A pair's and a field reference's `default` are checked only: a pair with a default added to a
table that has rows is refused (`dangling_ref`); a field reference is never added on data (below). A reference inside a
union arm, a dictionary value or a recursive entry (also through a definition used there) is `unsupported`.

**Writes**: naming a row that does not exist at that point, or a pair whose table is not listed, is `dangling_ref`
(`{ table, id }`). A checked write (`expect`) whose read showed another id for a link is `conflict`.

**Removal** of a linked row: `restrict` (default) refuses (`in_use`, naming the referrers); `clear` sets the link to
null (only with `nullable: true` on that use, else `unsupported` at schema save); `remove-item` removes the array item
holding it: the use must be an array's items or lie inside them (at `tags[]` the tag goes, at `lines[].details.author`
the `lines` item; at `details.author` it is `unsupported`). Repaired rows are written in the same call, validated whole
(a repair that breaks the row, e.g. below `minItems`, refuses the removal naming the row; formulas follow); more
rows to repair than [Limits](#limits) allows is `too_large` with the count of rows. The removals written together
(a `batch`, a `removeMany` in the call or as a job, its replays included) count as one: a row referring to several of
them counts once. `restrict` is checked first, across all of them: a referrer under it refuses `in_use` however many rows there are to repair. Rows removed together may link each other. Deleting a table some
schema links to is `in_use`, naming the linking tables, even with no rows.

**Migration**: a field that becomes a link (a plain string written as a `builtin:Link` use, keeping its id or its
place) has its values resolved to rows (unresolved: `dangling_ref`, nothing changes); one written plain again keeps the
ids of that moment as strings; a moved link field keeps its links. Arguments changed in a save: a new `to` keeps the
stored identities, so a value holding a row of the old table is `dangling_ref` (a same-named row of the new table does
not take over); `nullable` set to `false` with nulls stored is `invalid_data` naming the rows. A field becoming or
stopping being a pair is `unsupported`. An explicit `cast` at a link is `unsupported`.

### Table and field references
A `builtin:TableRef` field holds a table's name; a `builtin:FieldRef` field (also in array items) holds the path of a
field of the table named by the row's top-level field `of` (`of` naming anything but a table reference is
`unsupported`). A field reference may name a pair's members (`"owner.table"`, `"owner.row"`).

The engine keeps the table's and the field's identity: `renameTable`, a field rename or move (also inside a definition)
writes no row; reads show current names, an old revision the ones of its time; two uses of one definition
(`billing.city`, `shipping.city`) are two fields. A name or path that does not exist is `dangling_ref` (a table:
`{ table: '#tables', id: <name> }`; a field: `{ table: <its table>, path: Path }`). Deleting the table, or a migration,
save or merge that removes the field (a definition's field: for every using table) applies `onRemove` to every row
holding it, as for links (`restrict` refuses `in_use` naming the rows, in a migration's job too); a move of the field
`of` names rewrites `of` in the same step. A query on either is `unsupported`; a migration making a field a table
reference resolves names as for links; making a field a field reference or stopping it being one is `unsupported`.
Partial commit and revert follow the link rule: a table delete or field removal without the rows it repaired, or a row
without the new table or field it names, is `incomplete_selection` naming what to select too.

**Renames rewrite arguments where they are written**: `renameTable` rewrites `to` of every `builtin:Link` and
`builtin:LinkPair` use in every table and definition document (used by a table or not, local `$defs` included); a moved
top-level field rewrites the `of` that names it. A document read back holds the new names.

### Reads (methods of the links plugin)
- `backlinks(at, table, id, { after?, limit? }) → Page<{ table, id, path }>`: referrers at any point, ordered by
  (table, id, path); `path` is the field's `Path` (`['tags', '*']`, `['lines', '*', 'product']`; a pair's ends with
  `'row'`: `['owner', 'row']`); `after` = the page's `next`.
- `backlinkCounts(at, table, id, { upTo? }) → { table, path, rows }[]`: referring rows per field (a row holding it twice
  counts once); `upTo`: counted no further than `upTo + 1`, as `count`; absent: exact.
- `linksFrom(at, table, id) → { path, table, id }[]`: every reference the row holds with its concrete `Path`
  (`['tags', '2']`), ids as at that point; a table reference as `{ table: '#tables', id: <name> }`, a field reference as
  `{ table: <its table>, id: <path> }` (the stored field-reference value, text).
- `references(at, table, { field?, after?, limit? })`: rows holding the table, or that field of it (`field`: a `Path`,
  `['billing', 'city']`), in the shape, order and paging of `backlinks`.

All four: `not_found` for an unknown table.

---

## 12. Formulas

Plugin `formulas`, kind `builtin:Formula`. A formula field holds a value the engine computes on every write and
stores; a value sent for it is ignored. Its use takes two arguments, both required: `expression` (language
`@revisium/formula`, strict) and `result`, the schema of the value: `type` one of `string`, `number`, `integer`,
`boolean`, alone or with `null`, and an optional `default` (the fallback, below). Nothing else describes a formula
field: a constraint on it cannot be written, `title` and `description` sit beside `$ref`.

```json
{ "type": "object", "additionalProperties": false, "required": ["price", "qty", "total", "gross"],
  "properties": {
    "price": { "type": "number" },
    "qty":   { "type": "integer" },
    "total": { "$ref": "builtin:Formula", "title": "Total",
               "x-with": { "result": { "type": ["number", "null"], "default": 0 }, "expression": "price * qty" } },
    "gross": { "$ref": "builtin:Formula", "x-with": { "result": { "type": "number" }, "expression": "price * 1.2" } } } }
```

A `result` of another type (`object`, `array`), an unknown or missing argument is `invalid_data`.

The language is the one of `@revisium/formula` 1.0 (its `docs/language.md`): `if(…)` for a choice, `coalesce`/`isnull`
for null, a template `"{a} {b}"` to join text, words with `@` for the context. Formulas stored in an earlier syntax do
not parse (the engine does not migrate them).

**Reads within a row**: fields of the object the formula is in (top level: the row; `a.b`, `items[0].x`,
`sum(items[*].x)`); `@row.a` from the row root; `@parent.a` one object up (lists are not levels: from an item of
`lines`, `@parent.rate` is a field of the object holding `lines`). Formulas may read other formula fields; a formula in
a definition reads inside the definition.

**Inside array items**: a formula field may be a property of an object in array items (`lines[].amount`), computed for
every item in document order. `@index` (from 0) and `@count` give the position in the innermost list (`@outer.@index`
one list out); `@prev.x` / `@next.x` read the item before / after (null at the edge: `if(@index == 0, amount,
@prev.running + amount)` or `coalesce(@prev.running, 0) + amount`). A formula may read its own field through `@prev`
(a running total) or through `@next`, not both. A formula on an array item itself (`tags[]`) is `unsupported`. A field
named other than a plain word is read in backticks (`` `unit price` * qty ``), and a formula field may sit under such a key.

**Across rows**: through a `builtin:Link` field an expression reads the linked row (`category.discount`, further hops
`category.group.rate`, from items too: `sum(lines[*].product.price * lines[*].qty)`); a null link, or a row that is not
there, reads null. The link itself is no value (`not-scalar`): the id of the linked row is read through a system field
`builtin:id` of its table (`product.code`). `@referrers(<table>.<link>)` are the rows of `<table>` whose top-level link
`<link>` holds this row, a list in creation order (by `createdAt`; rows created by one call come in a fixed order), so
`[0]` is the first created and `[-1]` the last (`@referrers(<table>.<link>, <field>)`: by the value the formula reads
in that field, a `builtin:id` one included, texts by Unicode code point; rows without a value, or whose formula field
failed, first; equal ones in creation order, so `[-1]` is the last real value): `count(@referrers(orders.customer)[*])`, `sum(@referrers(orders.customer)[*].amount)`, `min`/`max`/`avg` (null
when none), `join(@referrers(orders.customer)[*].code, ",")`, `@referrers(orders.customer)[-1].amount`. No hop from a
referrer, and no backlink through a link inside a list (`unsupported`). One row reads a capped number of referrers of a
backlink ([Limits](#limits)): over that the read fails (`upstream`, never a partial value), cleared when the count is back.

**Recompute**: when a row is written, renamed or removed, or a migration or merge changes rows, every row whose formulas
read it is recomputed in the same Draft (and the rows reading those); a rename recomputes only rows reading the link
value or a backward aggregate. More such rows than [Limits](#limits) allows in the call: a `recompute` job; the call returns at once and those rows keep old
values until the job switches.

**Refusals at schema save** (`invalid_data` unless noted): an expression that does not parse, is part of a cycle (also
across tables, or a row reading its own field through a self link), or gives another type than its field (a nullable
input must be narrowed with `isnull`/`coalesce`); an expression written in the save that reads an unknown field
(`dangling_ref`, `{ table, path }` of the formula); a save that removes a field a formula of this or another table
reads, or moves a field a formula of another table reads (`in_use`, `{ table, path }` of that formula); deleting a table another reads backwards (renaming it
rewrites the expressions); casting a field to a type the formula reading it cannot take; a save after which an unchanged expression would read another field than before (a field removed and added anew
under its name: save them separately). `unsupported`: a save that moves a field and adds a new field under its old
name while an expression reads that name (save them separately).

**Places**: `enum`, `const` or `uniqueItems` on an object or array holding a formula field is `unsupported` (its
fallback could break them); a `result.default` of another type is `invalid_data`.

**Errors never refuse**: a write whose formula cannot be computed succeeds; the field holds its fallback (its
`result.default`; else null if `result.type` admits null; else `0`, `""`, `false`) and the row's note lists the error:

```json
{ "x-formula": { "errors": [
  { "path": ["lines", 1, "unit"], "reason": "upstream",
    "from": { "through": "lines[1].product", "cause": { "reason": "division-by-zero" } } },
  { "path": ["total"], "reason": "upstream", "from": { "place": "lines[0].amount", "reason": "division-by-zero" } } ] } }
```

One entry per failed occurrence, in computing order. `path`: object keys as strings, array indexes as numbers.
`reason`: a reason of the library (`division-by-zero`, `non-finite`, `out-of-range`, `invalid-value`, `limit`,
`upstream`, …). `from` (only `upstream`), as the library tells it: `{ place, reason }` = the field of this row where it
began; `{ through, cause }` = this row's link (`lines[1].product`) or backlink (`@referrers(kids.parent)`) the read came
through, `cause` = the reason noted in the linked row, or `{ reason: 'limit', cap: 1000 }` for too many referrers. Never
a row name.

**Migrations and history**: a migration recomputes every row of a table with formulas. A moved field is renamed in the
unchanged expressions of its own table that read it, and a renamed table in the expressions that read it backwards:
the engine writes the new text into `x-with.expression` of the use (a document read back shows it). Limit: a field
moved while a formula of another table reads it (through a link) is not renamed there: the save is `in_use`, naming
that formula. A field that becomes a formula (written as a
`builtin:Formula` use, keeping its id or its place) is recomputed in every row: values written in this Draft and not
committed are a loss (`data_loss` unless `allowLoss`). A formula written plain again keeps its last values. A new
`expression` recomputes; a new `result.type` casts the stored values, as does an explicit `cast` op at the field (§6).
Old revisions keep the values they stored. A partially committed or reverted field recomputes
that row's formulas; a partial commit or revert that would leave a stored value not matching its computation is
`incomplete_selection`, `subjects` = the rows to select too.

---

## 13. Files

Plugin `files` (a demo). A file field is a use of the shipped definition `builtin:File`, which takes no arguments
(beside `$ref` only `title` and `description`, §5):

```json
{ "type": "object", "additionalProperties": false, "required": ["title", "cover"],
  "properties": {
    "title": { "type": "string" },
    "cover": { "$ref": "builtin:File", "description": "Front cover" } } }
```

It holds `{ fileId, status, url }` (File version 1, `filesPlugin(1)`), `{ fileId, status, url, size, mimeType, hash }`
(version 2, `filesPlugin(2)`) or `{ fileId, status, url, size, mimeType, hash, fileName, width, height }` (version 3,
the current release). `width` and `height` are `0` for a file that is not an image. There is no `extension`: it is the
end of `fileName`.
- A write keeps every member but `fileId` of a file the row itself already had (same `fileId`; another row's file does
  not count). Any other file becomes `status: "pending"`, `url: ""` (version 2 also `size: 0`, `mimeType: ""`,
  `hash: ""`; version 3 also `fileName: ""`, `width: 0`, `height: 0`); a missing `fileId` gets one.
- `upload(branch, table, id, fileId, info?, { expect? })` marks it `uploaded` in the Draft (`expect`: the row's
  version, `conflict` when it changed since, as for a put), url `/files/<fileId>`. Its other members come from
  `info = { size?, mimeType?, hash?, fileName?, width?, height? }`, else `0`, `""`, `sha1:<fileId>`, `""`, `0`, `0`;
  `info` members the version lacks are ignored (version 1 takes none, version 2 the first three). `not_found` if the row
  has no such file. `exists` if the hash or size differs from an imported file's description, or from what any project,
  this one included, holds under that `fileId`, or when the key is freed and not yet forgotten (§16). An uploaded
  file's bytes never change: to replace a file, write a new file value (a new `fileId`) and upload that. An upload of
  a held key with the same hash and size goes through and still updates `mimeType`, `fileName`, `width` and `height`.
- `commit` (full or partial) is `upload_pending`, naming the rows, while a version it would publish holds a pending file.
- After `upgrade` a file keeps the members it had and gets the new ones blank: from version 1 `size: 0`, `mimeType: ""`,
  `hash: ""`, and to version 3 `fileName: ""`, `width: 0`, `height: 0` (version 1 goes to 3 in one `upgrade`). Until
  then a write of a row of a table using the older `File` is `upgrade_required`, so is a merge across versions.
- Holds: §16.

---

## 14. System fields

Plugin `system`. `{ "$ref": "builtin:createdAt" | "builtin:updatedAt" | "builtin:id" | "builtin:version" }` (strings,
`readOnly`) are **shown on read, never stored**. A write ignores a sent value (the field may be omitted); every read
(`get`, `list`, `query`, the version `expect` compares) shows the row's facts at that point:
- `createdAt`: the row's first write (UTC, `YYYY-MM-DDTHH:MM:SS.mmmZ`; one value on every branch, also after a merge).
- `updatedAt`: the last change of the row's data as this point's history saw it. Kept by a write that changes nothing,
  by `rename`, a migration and a commit; an edit moves it; an edit back to Head's data (also by bulk, partial revert of a
  field, a field publish leaving the row equal to Head) gives Head's value again; a merge that changes the data gives the
  merge time. All rows written in one call share one time.
- `id`: the row id at that point (follows `rename`).
- `version`: the row's `version` token (changes with any change of data, id or identity; not a counter).

**Objects**: an object whose every member is a system field is never stored and always shown. Any other object holding
one (mixed, or nullable) is stored as sent without the system members, so an absent one stays absent and a null one
null; such a mixed object may carry only `type`, `properties`, `required`, `additionalProperties`, `title`,
`description` and the engine's `x-` keywords (else `unsupported` at schema save). Putting back exactly what `get` shows is no change.
`draft().changes`, `diff`, `history` and merge compare stored data only.

**Schema changes**: adding a system field shows it on every row at once and moves no `updatedAt`. `unsupported`: turning a
plain field into a system field or back, keeping its node (remove one, add the other); a formula reading a system field;
a system field inside array items. Queries: §8 (`builtin:version` cannot be queried, sorted or indexed).

---

## 15. Export, import, apply

The package format, with examples: [EXPORT.md](EXPORT.md).

### `export(at, dir, { filesUrl? }) → string`
Writes one committed revision (a revision id or a Head; a Draft is `unsupported`) into folder `dir`:
`manifest.json`; `catalog.ndjson` (every definition and table schema as stored, with `x-id`s);
`rows/<table>/<00001…>.ndjson` (rows in id order, 10,000 a piece, each `{ uid, id, createdAt, updatedAt, data }`, data as
`get` shows it: links by id, formula values); `files.ndjson` (every file in use: `fileId`, `digest`, `size`, `mimeType`,
`urls`, `table`, `id`, `at`; `filesUrl` prefixes a relative url). Returns `"sha256:<hex>"` of `manifest.json`, the
package's digest; the same revision exported twice gives the same bytes. `unsupported` (naming table and row): a
number JavaScript cannot hold exactly; a property name with `.` or ending in `[]` in a project that uses field
references.

### `import(branch, dir, digest, { wait? }) → Operation`
Loads a package into a project whose Draft has no change and whose tables and definitions are only the built-ins (else
`invalid_state`), as a job. The package is checked whole: the digest; every part with its line count and digest (the
declared size is not compared); built-ins equal to the project's and the
engine's (else `upgrade_required`); schemas; every row (a lowercase `uid` used once, valid data); every link, table and
field reference resolving inside the package (`invalid_data` naming part and line, `dangling_ref`, …). It appears all
at once as uncommitted Draft changes, or not at all. Rows keep ids and both dates; tables, definitions and rows get
identities of their own (importing the same package into the same project again lands on the same rows); formula values
are recomputed; a waited call returns the builds of declared indexes in `pending`.

**Files on import**: a file is `uploaded` when this installation already holds a file of that `fileId` with that hash and
size (the project then holds it too), else `pending` with its description kept and `url: ""`: the host fetches it and
calls `upload`.

### `apply(branch, dir, digest, { rowsOf?, mirror?, dry?, cast?, wait? }) → Operation<ApplyResult>`
Loads a package into a project with content whose Draft has no change at all (an edit and its undo count: `invalid_state`,
revert first). The package is always `dir` and `digest` as given: members of those names in the options are ignored.
- **Matching**: tables, definitions and rows by identity first (a target that got its content from this source: renames
  are followed), else by name (table by name, field by its place in the schema, row by id: the target keeps its own
  identity and `createdAt`), else new.
- **The package wins**, in the Draft: each package table's schema becomes the package's (the engine derives the migration
  and runs it on the target's rows; a field only the target has goes with its values); its rows replace the matched rows;
  a row identical to the target's leaves no trace. Rows, tables and definitions only the target has stay, unless
  `mirror: true` (a whole package only; with `rowsOf` `unsupported`), which removes them through the usual removal rules
  (over its [limit](#limits): `too_large`).
- `createdAt`: the target row's own, else the package's. `updatedAt` of every row the apply creates or changes is the time
  of the apply.
- `rowsOf: [tables]` loads rows of those tables only (a link to another table must find its row in the target by id);
  `rowsOf: []` schemas only; `dry: true` runs to the end and keeps nothing (same refusals); `cast: 'lenient'` as for a
  save.
- `result`: `{ catalog: [{ name, change: 'none'|'changed'|'added'|'removed', by?: 'uid'|'name', renamedFrom?, ops }],
  rows: { <table>: { lines, added, adopted, changed, removed } } }`, counted as `diff(head, draft)` shows them
  (`wait: false`: `job(id).result` once done).
- Refused, nothing applied: an id of the package held by a target row the package does not match (`exists`, naming
  table and id); a package table or definition the target deleted (`invalid_state`), or a table renamed onto a name the
  target holds (`exists`); a package row whose identity lives in another table of the target (`exists`); a schema change swapping two field
  names (`unsupported`); any row, package or target, the new schema refuses (named).

### Both
An import or apply is refused, nothing queued: while the branch has an unfinished job (`job_pending`), while a
migration job is queued or running (`job_pending`) or the Draft holds a migration (`migration_pending`), and while the
Draft has stale tables (`stale`, §10). While an import or apply runs, every write to the branch is `job_pending`; reads
are served. A request id makes a retry
return the same job even when the folder is gone (`wait` is not part of the call; the digest and other options are).
The job reads the folder in several steps: until it ends, every instance that runs a worker needs the folder at the
same path.

---

## 16. Retention

Nothing is ever removed unless a host call or a configured policy asks. Policies with a worked example:
[RETENTION.md](RETENTION.md).

### Soft delete
- `deleteBranch(branch, { cascade? })` hides a branch from every read and write by name and by any of its revision ids
  (`not_found`), from `branches()` (listed by `branches({ deleted: true })`), and its jobs from `jobs`/`job`. Nothing else changes; its name stays taken
  (`exists`) until purge. Refused: the project's first branch, the one without a fork point, whatever its name
  (`invalid_state`: delete the project); while a live branch descends from it
  (`in_use`, `subjects` = those branches as `{ table: '#branches', id }`; `cascade` deletes them too, one time for all); while one of them has an unfinished job
  (`job_pending`).
- `restoreBranch(branch, { cascade? })` brings it back exactly as it was (Draft edits and pins included). Refused under a
  deleted ancestor (`invalid_state`: restore that first). `cascade` restores the branches deleted in the same act, not earlier
  ones. During a purge: `job_pending`.
- Root: `deleteProject(name)` (not `default`) makes the project and all its handles answer `not_found`, also for the
  calls that name no branch (`branches`, `forgetRequests`, the project's `setRetention`, `usage`, `audit.log`,
  `audit.digests`), except a replay of a stored request (§17);
  `restoreProject(name)` brings back the branches that were live then; `projects({ deleted: true })` lists the deleted
  ones with their `deletedAt`.

### Purge (final)
`purgeBranch(branch, { cascade?, wait? })` removes a deleted branch (with `cascade`, every branch below it) and all it
wrote: versions, revisions, jobs, merge records, the physical index of a table only it had. Root:
`purgeProject(name, { wait? })` removes a deleted project, its requests and its file holds. A purge is a job of the
branch (of the first branch for a project) and ends by removing itself: a waited call returns when it is gone (repeat it under the same request id to wait). Refused: while the branch is live (`invalid_state`); with branches below it and no `cascade` (`in_use`); while any of its
branches has an unfinished job (`job_pending`; a queued policy run does not count); while a stored request names one of
their jobs (`invalid_state`: `forgetRequests` first).

Limit: `purgeBranch(branch, { wait: false })` returns the job's id, but `job` and `waitJob` cannot read it: the job
belongs to the deleted branch, and it removes itself with the branch. The purge is complete when the branch is no
longer listed by `branches({ deleted: true })`. For `purgeProject(name, { wait: false })`, it is complete when the
project is no longer listed by `projects({ deleted: true })`.

### Pins
`pin(rev, label)` (a label replaces the one before), `unpin(rev)`; `revisions()` shows `pin`. A pinned revision is never
squashed.

### Squash
Removes committed revisions; never rewrites one. Always kept (protected): Head; a pinned revision; a revision another
branch was forked at (also of a soft-deleted branch, until purged); every revision a merge took from (until either branch
is purged); with `before`, everything from it on. A row version is kept while a kept revision shows it; the newest
version of a row is never removed. Every kept revision, Head and Draft read exactly as before, version tokens included;
a removed revision is `not_found`; `history` shows a change made in a removed revision under the kept revision that
first shows it, with that revision's time (a table history's `rows` counts what it folds); merges give what they gave
before.

`squash(branch, { policy?, before?, dry?, wait? }) → Operation<SquashResult>` (`SquashOptions`) runs now, as a job: the policy in force, a one-off `policy`, or `before`
alone (a revision of the branch: every unprotected revision below it); none of them is `invalid_state`. `result:
{ removed }`: the revisions it removed, oldest first (the job records them as it removes them). It cannot be cancelled; while it runs every Draft
change, commit, revert, merge and migration of the branch goes on.

### Policy
`{ keepLast?, keepFirst?, keepWithin?, keepHourly?, keepDaily?, keepWeekly?, keepMonthly?, keepYearly? }` (restic's
rules, kept by union): counts are positive integers; `keepWithin` is `'<n>h'` or `'<n>d'`, measured back from the newest
revision; a period rule keeps the newest revision of each of the last n periods (UTC; weeks start on Monday) that have
one. `{}` or anything else: `unsupported`.
- `setRetention(policy | 'off' | null, { branch? })`: the project's policy, or one branch's (replacing the project's there;
  `'off'`: never automatically; `null`: back to the project's). With a policy in force a commit (also partial) queues one
  automatic run, taken after a short quiet spell; a burst of commits gives one run; a commit never waits for it.
- `retention(branch) → Retention | null`: the policy in force.
- `squash(branch, { policy?, before?, dry: true })`: the dry run, `result` = every revision `{ rev, committedAt, keep }` with the
  reasons it stays (`head`, `pin:<label>`, `fork:<branch>`, `merge:<branch>`, `after`, `last`, `first`, `within`, `hourly` … `yearly`);
  one with none is what that squash removes. A `policy` given here is not stored.

### Requests and files
- `forgetRequests(before)` (an ISO time) forgets this project's request ids stored before it; returns `{ forgotten }`. A retry
  with one runs as a new call.
- A project holds every file it ever uploaded until it is purged (soft delete keeps the holds). Every hold of one key,
  in this project or another, has the same hash and size. Root: `freed()` lists file
  keys no project holds any more; the host deletes their bytes, then calls `forgetFreed(keys)`; until then an upload of
  such a key is `exists`. A row's file that its project holds keeps its receipt (status, size, type, checksum) after the
  versions that showed it were squashed.
- With the files plugin: `usage() → { files, bytes }` on a project handle, the files it holds (each key once, the size
  its upload was told; a pending file counts nothing); on the root, `usage(projects?) → { project, files, bytes }[]`, one
  entry per project (by name; all when none are named). `freed` and `forgetFreed` exist on the root only, and only with
  the files plugin.

---

## 17. Requests and admission

### `with({ request?, expectDraft?, actor? }) → handle`
Returns the same handle (a project's, or the root's with `createProject`, `projects`, `project`; never `init`/`close`)
bound to that call context; every method of it carries the context; `with` again replaces it. The context is taken
when `with` is called, as an argument is (API rule 17): a later change to the object does not reach the handle.

- **`request`**: an idempotency key chosen by the client, unique per project (the root's calls are project `default`'s).
  The first success of a call that writes is stored with its result; a retry with the same id (lost reply, restart, any
  handle of the project) returns that result without doing anything: a `put` retried after another editor's write leaves
  the other editor's value; a `commit` returns the same revision; a `merge` does not merge again; a job-starting call
  returns or waits for the same job (with `wait` or not) and a failed job's refusal is thrown again. A retry while the
  first attempt still runs waits for it. A refused attempt stores nothing. The same id for another call (another method
  or other arguments) is `conflict`; a request id on a call that writes nothing (a read, `waitJob`, `jobs`) is
  `unsupported`. Ids are kept until `forgetRequests`. A replay returns the stored result and changes nothing, also
  after its branch or project was deleted. A project's purge removes its request ids.
- **`expectDraft`**: a `version` from `draft(branch)` (or a Draft write's `draft`). A call that changes that branch's Draft (any write, commit, partial
  commit, revert, merge into it, a job's start, a change set, `upload`) is `conflict` if the Draft moved since; it waits
  for writes in flight first. A retry of a stored request with its old `expectDraft` returns the stored result.
  Limit: a row write that writes nothing still moves the Draft's version (§7), so after one the next call with the
  older version is `conflict` though the Draft shows the same content: read `draft(branch)` again.
- **`actor`**: `{ id }`, who calls: an id of a bounded size ([Limits](#limits)), else every call of the handle is `invalid_data` (before
  the host's hook). Passed to the hook and to the recorder; the engine itself stores none.

### The recorder (`audit`)
`create(url, plugins, { audit })` takes a `Recorder`: the audit module, `audit({ level })`, the one the package ships;
it returns a `Recorder<AuditApi, AuditAdmin>`. `Recorder` is an opaque type: its members are not part of the public
contract in 1.0 (a recorder of one's own is not supported). With it, every handle has `audit: AuditApi` (its project's
reads: `log`, `blame`, `history`, `editors`, `digests`) and the root `audit: AuditAdmin` (those, plus the settings
below); without it, neither has `audit`.

### The audit module (`audit` from `@revisium/engine`)
`create(url, plugins, { audit: audit({ level, keep: { events, edits } }) })` with the shipped recorder. Its tables
(`audit_actor`, `audit_event`, `audit_edit`, `audit_digest`, `audit_keep`, storage `audit`, format 1) are made by `init`
like a plugin's; an engine without the module is refused on a database that has them, and one with it on a database
that lacks them until `init`.

- **Levels.** `off` (nothing recorded; reads answer what is stored), `admin`, `changes` (default), `edits`; another
  name is `invalid_data`. Each level records the previous one's events too:
  - `admin`: `createProject`, `deleteProject`, `restoreProject`, `purgeProject`, `fork`, `deleteBranch`,
    `restoreBranch`, `purgeBranch`, `pin`, `unpin`, `setRetention`, `forgetRequests`, `forgetFreed`,
    `audit.setLevel`, `audit.setKeep`, `audit.cut`, `audit.eraseActor`, a squash's removal (`squash`) and the queueing
    of a squash run;
  - `changes`: `commit`, `publishChangeSet`, `revert`, `dropChangeSet` with `revert`, `merge`, `import`, `apply`,
    `migrate`, the schema and definition saves, `createTable`, `renameTable`, `deleteTable`, `upgrade`, `patchMany`,
    `removeMany`, `ensureIndex`, `cancelJob`, and job phases: `queued` for every job a call queues, `visible` at a
    migration's or bulk job's switch, `failed`, `cancelled` when its cleanup ends it (a recompute: `failed` only);
  - `edits`: who wrote rows. One edit per call (or job step), branch, table and op (`put`, `patchMany`, …, `rename`,
    `remove`) with the rows' uids and count; a recompute's `queued` and `visible`. One statement per row-writing call.
    An import notes no edit for its rows: they keep the package's dates, so they have no writer. An apply notes each
    piece it loads as one table-wide edit (no uids), the writer of every row it creates or changes. A migration keeps
    every row's `updatedAt`, so it never becomes a row's writer, also when a plugin notes row facts during it. A fold,
    seal or squash writes no edit.
- **What an event holds.** The call's op, its actor, request id, project (for a lifecycle call: the project it acted
  on), branch, revision (a commit's), and `detail`: its named arguments (branch, table, name, `from`, a commit's
  message, never row data) with what the engine noted (`partial`, `changes`, `tables`, `scope` ids, …). Each job phase
  is an event of its own (`op: 'job'`, `job`, `detail: { kind, phase }`). A step of a job is recorded by its requester
  (the actor of the job's `queued` event); a job no recorded call queued is the `system`. A dry run, a refused call
  and a replay record nothing.
- **`log({ actor?, branch?, table?, op?, level?, job?, from?, until?, edits?, after?, limit? }) → Page<AuditEvent>`** on
  every handle: its project's events, newest first (page size: [Limits](#limits)); with `edits: true` its edits too, merged
  by id. An event: `{ id, recordedAt, by, op, level, branch?, rev?, job?, request?, detail? }`; an edit: `{ id,
  recordedAt, by, op, level: 'edits', branch, job?, table, rows }` (`table`: its latest name). `by`: `{ id }`,
  `'unknown'` (no actor), `'system'`, `'erased'`. `[from, until)` are ISO times; `table` matches the events whose
  `detail.table` names it and the edits of a table that had that name; `job`: every event of that job and the
  `cancelJob` that names it.
- **`blame(at, table, id) → { writer?, revision? } | null`** on every handle: `writer` `{ by, op, recordedAt, job? }`
  is the call that stamped the row's `updatedAt` (its last editor as the engine dates it: an equal write or a migration
  keeps it, a field publish or revert keeps the row's last editor, an edit back to Head's data shows Head's writer),
  found among the edits of the branches the point sees at that millisecond, the version's own branch first, an edit
  of the row before a table-wide one. Two writes of one row on one branch in the same millisecond: the later one. No
  writer: written below `edits`, before the module, by an exact import, or older than the window. `revision` `{ rev, by, message?, partial }` names the revision that shows the version (none
  in a Draft) and its commit's actor (`'unknown'` without its event). `null`: no such row; a missing table is
  `not_found`, as `get`.
- **`history(at, table, id, { after?, limit? }) → Page<{ rev, kind, updatedAt, writer?, revision? }>`** on every handle:
  the versions of the row that changed it along the point's lineage (`rev` null for the Draft's), newest first, each
  with its writer and revision as `blame` gives them (a `removed` entry: the removal's caller); one query for the
  page's writers.
- **`editors(at) → { items: { by, rows }[], more? }`** on every handle: who changed the rows that differ at a revision
  from the revision before it, or in a Draft from Head (net: a row edited back is no change), counted per `by`, most
  rows first. Only rows whose id or `updatedAt` differ from that revision's count: a migration keeps a row's
  `updatedAt`, so a row it only rewrote is not listed. Known gap: a field publish gives Head's row the Draft row's
  `updatedAt`, so right after it the Draft's remaining edit of that row is not listed. An edit stamped in the same
  millisecond as the version of the same row at that revision is not counted. Each row by its writer as `blame` finds it; a removed row by its removal; no writer
  (written below `edits`, out of the window): `'unknown'`. Changed rows are joined up to [Limits](#limits);
  `more: true` when there are others. The rows of a table deleted as a whole are not listed: the `deleteTable`
  event names who deleted it.
- **`digests({ actor?, branch?, from?, until?, after?, limit? }) → Page<{ day, branch, by, table, calls, rows }>`** on
  every handle: what the cut left of its project's edits, per day (UTC), branch, actor and table: how many edits
  (`calls`) and how many rows; newest day first (page size: [Limits](#limits)). `[from, until)` are days. Pages go by
  position: the cursor counts the digests before it, so a cut that runs between two pages can shift them.
- **Retention.** Events and edits are each kept for a window: `keep` of `audit()` (`'<n>d'`, `'<n>h'`, `'<n>m'`,
  `'<n>s'`, null: forever; defaults `events: null`, `edits: '90d'`) until a window is stored with
  `audit.setKeep({ events?, edits? })` on the root (each given one; shared by every engine of the database;
  `audit.keep() → { events, edits }` reads those that hold). One window of each for the installation. The cut is an
  upkeep job (`owner` kind, key `audit-cut`) queued by a commit at most once an hour per engine; each step deletes up
  to 10,000 of the oldest edits out of their window, adding each to the digest of its day, branch, actor and table
  (the edits of a project whose purge is in the journal are deleted without a digest), and up to 10,000 of the
  oldest events out of theirs, with the digests of the days before that window. `audit.cut() → { done }` runs one
  step at once (done: fewer than 10,000 of each were left).
- **On the root:** `audit.setKeep`, `audit.keep`, `audit.cut` (above, recorded as admin events); `audit.log({ project, … })` reads another project's journal by its number, also after its purge
  (the number is in the `detail.project` of its lifecycle events); `audit.level()`; `audit.setLevel(level)` (this
  engine instance only; recorded with `{ from, to }`, also from or to `off`; the level is set once the call's
  transaction has committed, and only when the call ran: a call that fails changes nothing, and neither a failed call
  nor a replay of the request undoes another change. Limit: two level changes at once can record a wrong `from`); `audit.eraseActor(id) → { records }`:
  the id is removed from every record (events and edits read `'erased'`), and the erase is an event `{ records }`
  without it.
  Data, revisions and messages are not touched.

### The host's hook
`create(url, plugins, { admit })` with `admit({ project, op, args, actor }) => boolean | Promise<boolean>`, asked once
before every call of every handle (`op` = the method name, e.g. `put`, `upload`, `createProject`; reads too). `false`
refuses `forbidden` before anything is read or written. No hook: everything is allowed. Roles and users stay the host's.

---

## Limits

Every cap and default size of the engine, in one place; the other pages link here. A call over a cap is refused
`too_large` and the message names the cap, unless the row says otherwise.

| What | Limit | Over it |
|---|---|---|
| Rows in one `putMany` or `batch`; ids in one id list (`patchMany`, `removeMany`) | 2,000 | `too_large` |
| Rows `patchMany` / `removeMany` change inside the call | 500 | the call runs a job of its kind |
| Formula dependants of a write recomputed in its transaction | 500 | a `recompute` job, named in `pending` |
| Referring rows the removals written together repair (`clear`, `remove-item`; a row holding several references counts once; a `removeMany` job: all its rows, its replays included) | 500 | `too_large` with the count |
| Linked rows whose `restrict` referrers an `in_use` refusal of a row removal reads, in the call or by a job (the first by id; at most 501 referrers each; its `subjects`: the first of those) | 501 | the later linked rows' referrers go unnamed |
| Rows a `mirror` apply removes one by one (tables dropped as tables do not count) | 10,000 | `too_large` |
| Versions of a table before it is big (`scanLimit`, a `create` option) | 10,000 | unserved queries and counts `scan_refused` |
| Versions a `find` reads | `scanLimit` | `scan_refused` |
| Referrers one formula reads per row (`@referrers`) | 1,000 | the formula fails, its note says `limit` |
| Things a refusal names in `subjects` | the first 10 | not listed |
| Failing rows a dry save lists (`failing`) | 100 | not listed |
| Commit message (`commit`, `publishChangeSet`) | 2,048 UTF-8 bytes | `invalid_data` |
| Actor id (`with({ actor })`) | 1–128 UTF-8 bytes | `invalid_data` |
| Page size (`limit`; a query's `take`) | default 100, no maximum | — |
| Page size of the audit module's `log`, `history`, `digests` | default 100, at most 500 | a page of 500 |
| Changed rows `audit.editors` joins | 10,000 | `more: true` |
| Fields in one ordered index entry (`x-indexes`) | 1 to 3 | `unsupported` |
| Characters of a text value an index key holds | the first 200 | ordered by those |
| Finished jobs a branch keeps (`jobs(branch, { finished: true })`) | the last 100, and every job a stored request names (until `forgetRequests`) | older ones `not_found` |
| Tries of a job step (not a step kind, `sweep` or `clean`) | 3 | the job fails |
| Wait before a retry | 1 s per failed try in a row, at most 60 s | — |
| Job lease (`lease`, a `create` option; a partial revert's index drop too) | default 10,000 ms, renewed every quarter | another worker takes the job (another builder, the index name) |
| Wait of `close` for an index build in flight (`timeout`) | default the job lease | the build is cancelled, its job left queued |
| Schema trees and validators an engine keeps in memory | 1,000 each | the oldest goes |
| Formula graphs an engine keeps (one per set of table versions) | 1,000 | the oldest goes |
