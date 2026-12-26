# Revisium engine — how the engine works

The engine is a TypeScript library that a host service calls in-process to keep versioned, schema-checked JSON data in
PostgreSQL. A row write such as `put` goes to the Draft of a branch and passes the table's JSON Schema and the plugins'
hooks in one transaction; a commit turns the Draft into an immutable revision. All of it is stored as row versions in
one PostgreSQL schema, read through one visibility rule.

What the engine is: [OVERVIEW.md](OVERVIEW.md). Tasks with code: [GUIDE.md](GUIDE.md). Every method and error:
[API.md](API.md).

## Layers

```mermaid
flowchart TD
  host["host service"] -->|"create(url, plugins, options)"| api
  api["api: handles, the host's admit hook, request ids"] --> features
  features["features: rows, schema, migration, draft, refs, derive, read, merge, export, retention"] --> jobs
  features --> store
  jobs["jobs: worker, generations, replay, switch, sweep"] --> store
  store["store: the engine's SQL"] --> pg[("PostgreSQL, schema revisium")]
  features <-->|"hooks: prepare, before, after, beforeCommit, checkPartial"| plugins["plugins: links, formulas, files, system"]
  store -.->|"facts of each call"| audit["audit module (optional)"]
  audit -->|"same transaction, own tables"| pg
```

Imports go only downward: `api → features → jobs → store`. Plugins import only the contract and pure helpers. They read
rows through typed reads and write them through the engine's write path; a plugin with tables of its own (files) has
SQL only for those. The audit module receives the facts noted during a call and writes them before that call's
transaction commits.

Two checks keep the structure, both part of `pnpm test`:
- **The module gate** (`pnpm run check:structure`, `tools/structure.ts` over dependency-cruiser). `tools/modules.json`
  lists the groups, lowest first (`foundation`, `versioning`, `runtime`, `data`, `operations`, `api`), and the
  modules: each module's group, the modules it may import (by name) and its files; each source file has exactly one
  module. The gate refuses an import outside the importer's list, an import into a higher group, an import upward
  across the base's layer folders while they exist, a cycle, an import of a file inside a module's folder other than
  its `index.ts`, a suite (or a helper it reaches) importing anything in `src/` but the package entry, an import that
  does not resolve, a dynamic import of a computed specifier, a file no entry reaches, and a file in no module or in
  two. The imports that break the map today are listed in `.dependency-cruiser-known-violations.json`, one entry per
  dependency and kind; the gate passes only on exactly those, and only when they are no more than at the merge base
  with `origin/next`, so the list only shrinks.
- **The lint limits** (`.oxlintrc.json`). In a module's folder a file has at most 200 lines, a function at most 40
  lines, 4 parameters, nesting 3 and complexity 10. A folder is held to them once its module is in the limits list.
  The total line count is reported (`pnpm run lines`), never gated.

## The data model

```
project "shop"                         one name space: branches, tables, definitions, jobs, requests
└─ branch "main"                       head, draft, lineage (which branches it sees, up to where)
   ├─ revisions  r1 ─ r2 ─ r3          committed, immutable; r3 = Head
   └─ Draft                            the one editable state, a number above Head
      ├─ table "products"              a row of the catalog table: { schema }
      │  └─ row "lamp"                 versions in `ver`, one identity (uid) across renames
      └─ definition "project:Money"    a catalog row too
```

- Tables, schemas and definitions are versioned the same way as rows. A point to read is a Draft, a Head or a revision.
- A **touch** is one committed write transaction of a Draft; the Draft's version (its token) is its number and its
  touches.
- The **seal** is a background job that marks, after each commit, the versions that commit superseded.

## Glossary

- **Draft**: the one editable state of a branch, numbered above its Head; every write goes to it.
- **Head**: the newest revision of a branch.
- **Point**: what a read takes (`At`): a branch's Draft, its Head, or a revision.
- **Revision**: one committed, immutable state of a branch, with its parent.
- **Touch**: one committed write transaction of a Draft; a Draft's version is its number and its touches.
- **Generation**: the number above the Draft at which a job builds its result, invisible until the job switches.
- **Seal**: the background job after a commit that marks the versions that commit superseded.
- **Sweep**: the step after a job's switch that folds the rows left at the old Draft number into the generation.
- **Owner**: a plugin or module with tables of its own and its own storage stamp (the files plugin, the audit module).
- **Lineage**: which branches a branch sees, and up to which revision of each.
- **Fork point**: the revision a branch was forked from; its lineage is cut there.
- **Change set**: a named selection of Draft changes that several writers fill, then publish or drop as one.

## The path of one write

`shop.put('main', 'products', 'lamp', { price: 25 })` is one transaction:

1. The project handle asks the host's `admit` hook and opens the call's context with the actor and the request id:
   [projects](architecture/projects.md).
2. The transaction begins. With a request id, it claims the id first, and a retry returns the stored result:
   [projects](architecture/projects.md).
3. The branch row is locked `for share`, behind a shared advisory lock (`for update` when the call checks a version or
   `expectDraft`). The guard table refuses the write in Draft states that forbid it, such as an import running
   (`job_pending`): [writes](architecture/writes.md).
4. Row ids written in link fields become row identities: [links](architecture/links.md).
5. `prepare`: plugins compute formulas and mark new files pending: [formulas](architecture/formulas.md),
   [files](architecture/files.md).
6. The row is validated against the table's JSON Schema (`invalid_data`): [schemas](architecture/schemas.md).
7. `before`: the hooks take their locks. The version is stored at the Draft number, replacing this Draft's earlier
   version of the row: [storage](architecture/storage.md#draft-over-head). If a job runs on the branch, a trigger on
   that insert records the row for replay into the job: [jobs](architecture/jobs.md).
8. `after`: references are checked and dependent formula rows recomputed, inline or by a job:
   [links](architecture/links.md), [formulas](architecture/formulas.md).
9. The Draft gets a touch, the audit facts are written, and the transaction commits: [audit](architecture/audit.md).

Migrations and imports do not take this path row by row: they write a staged generation in SQL, and a pass through the write
path then runs the hooks over the rows written ([jobs](architecture/jobs.md)). Creating a definition writes the catalog row directly.

`shop.commit('main')` is a transaction of its own, with steps 1 and 2 as above:

1. The branch row is locked exclusively, so no write is in flight. The commit is refused while a job that guards the
   Draft runs (`job_pending`), while tables wait for a recompute (`stale`), and when the Draft equals Head
   (`no_changes`): [revisions](architecture/revisions.md#commit).
2. `beforeCommit`: the files plugin refuses a file not uploaded yet (`upload_pending`).
3. One statement writes the revision, moves Head to the Draft number, takes a new Draft number and queues the seal:
   [revisions](architecture/revisions.md#commit).
4. Later, in the background, the seal sets `ended` on the versions the commit superseded, so reads skip them:
   [storage](architecture/storage.md#the-seal).

## The path of one read

`shop.get({ branch: 'main', at: 'draft' }, 'products', 'lamp')`:

1. The host's `admit` hook decides the call, as for a write: [projects](architecture/projects.md).
2. One read-only, repeatable-read transaction: every step below sees one state of the database
   ([storage](architecture/storage.md#read-consistency)).
3. The point is resolved to a branch id and a number: the Draft number here, `head` for a Head, the revision itself for
   `{ rev }`; a missing branch or revision is `not_found`: [revisions](architecture/revisions.md).
4. The table's schema tree comes from its cache, keyed by the catalog row's version and those of the definitions it
   uses: [schemas](architecture/schemas.md).
5. The row is found by `(tbl, id)`. Versions whose `ended` lies at or below the reader's cut are skipped by an index
   range, and `visible()` decides the rest: [storage](architecture/storage.md#visibility).
6. Links are shown as the ids their target rows have at this point; then each plugin's projection adds its fields:
   [links](architecture/links.md), [plugins](architecture/plugins.md).
7. A `list` or a `query` reads one row more than the page; `next` is the last row's id, passed back as `after`:
   [queries](architecture/queries.md).

## The parts

Each page relies only on the pages before it.

1. **[Storage](architecture/storage.md).** Rows, tables and schemas are versions in one table, `ver`, stamped with the
   number of the revision that wrote them. One function decides visibility through the `lineage` table. A commit moves
   pointers and copies no version.
2. **[Revisions and branches](architecture/revisions.md).** Commit, partial commit and revert, change sets, fork,
   merge points and squash: what each publishes or drops, and what it refuses.
3. **[Table schemas](architecture/schemas.md).** A table is one JSON Schema document, a row of the catalog table.
   Shared definitions (`project:<name>`) and plugin built-ins (`builtin:<name>`) are used by `$ref`.
4. **[Writes](architecture/writes.md).** `put`, `patch`, `batch`, `putMany`, `copy`, `rename`, `remove`; row times;
   `expect` and `expectDraft`; the locks each call takes and what two concurrent writers get.
5. **[Links and references](architecture/links.md).** A link stores the target row's identity, so a rename writes one
   version and no referrer. Removal policies run on the final set of removed rows.
6. **[Formulas](architecture/formulas.md).** Computed fields are stored. Dependent rows, also across links, are
   recomputed after the write, or by a job when there are many.
7. **[Queries and search](architecture/queries.md).** Filters and sorts with keyset paging, declared indexes, full-text
   search, bounded counts. On a big table a query runs only when a ready index serves it (`scan_refused`).
8. **[Jobs](architecture/jobs.md).** A migration, a change of many rows, a recompute of many rows or an import
   builds the next state of the Draft at a number above it, in short transactions. Row writes made meanwhile are
   replayed into it (an import or apply refuses them); then a switch makes it the Draft at once.
9. **[Migrations](architecture/migrations.md).** A schema change that rewrites rows is the Draft's one migration, run
   as a job, with casts and a dry run. It refuses to erase values from rows edited in the current Draft without consent
   (`data_loss`); values the rows inherit from Head it may remove without that refusal.
10. **[Merge](architecture/merge.md).** Three-way and field-level from a chosen base; the changes are ordinary Draft
    writes through every hook; one conflict refuses the whole merge.
11. **[Plugins](architecture/plugins.md).** A plugin owns a schema keyword and ships built-ins; the base calls its
    hooks around every row write, in the same transaction. The internal contract, not a public API in 1.0.
12. **[Files](architecture/files.md).** Pending files and uploads, holds, freed keys, usage, and file versions.
13. **[Audit](architecture/audit.md).** An optional module that records who did what in tables of its own, in the
    transaction of each call, at a chosen level.
14. **[Projects and isolation](architecture/projects.md).** A project's names, ids and revisions are never seen from
    another project. The host's `admit` hook decides every call; a retry under the same request id returns the first result.
15. **[Packages](EXPORT.md).** Export of a revision as a folder; import and apply of one into a Draft.
16. **[Retention](RETENTION.md).** Squash policies: which revisions a branch keeps and when the rest go.

The **[code map](architecture/code-map.md)** lists every folder and file: the base, [how the base
works](architecture/code-map-rules.md), and [plugins, schema builder, audit, tests](architecture/code-map-plugins.md).
Running the engine: [OPERATIONS.md](OPERATIONS.md).

## Limits across the parts

- Each engine instance runs a worker by default; `create(url, plugins, { worker: false })` turns it off. Jobs, seals
  and squashes then wait until some instance with a worker takes them; reads stay correct but get slower.
- All revision numbers of a database come from one sequence; running out is not checked
  ([storage](architecture/storage.md#limits)).
- `init` refuses a database whose engine tables are in another storage format (`unsupported`) and converts nothing. It
  upgrades the tables of a plugin or module that has upgrade steps from their stamped format.
- The plugin contract is internal in 1.0: a host uses the shipped plugins only.
