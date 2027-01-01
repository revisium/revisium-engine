# Revisium engine — overview

The engine is a **TypeScript library that keeps versioned, schema-checked JSON data in PostgreSQL**. A host service
calls it in-process; there is no server, no network layer and no framework inside. Everything it stores lives in one
PostgreSQL schema; it needs no extensions and no other services.

```ts
import { create, links, tableRefs, fieldRefs, formulas, files, system } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!, [links, tableRefs, fieldRefs, formulas, files, system]);
await engine.createProject('shop');
const shop = await engine.project('shop');
```

Other documents: [GUIDE.md](GUIDE.md) (tasks with code), [API.md](API.md) (every method and rule),
[EXPORT.md](EXPORT.md) (packages), [RETENTION.md](RETENTION.md)
(history cleanup), [OPERATIONS.md](OPERATIONS.md) (deployment),
[ARCHITECTURE.md](ARCHITECTURE.md) (how the engine works), [architecture/storage.md](architecture/storage.md)
(storage), [architecture/revisions.md](architecture/revisions.md) (revisions and branches),
[architecture/code-map.md](architecture/code-map.md) (code map).

## Data model

```
engine (one PostgreSQL database)
└─ project "shop"                    isolated: names and ids of one project are never seen from another
   ├─ branch "main"
   │   ├─ revisions  r1 ─ r2 ─ r3     committed, immutable; r3 = Head
   │   └─ Draft                       the one editable state on top of Head
   └─ branch "feature"  (forked from main at r2)
       ├─ revisions  r2' ─ r4
       └─ Draft
```

- **Project**: a tenant. It owns branches, tables, definitions, change sets, jobs and requests. Its first revision
  holds the built-in definitions of the plugins (`builtin:File`, `builtin:createdAt`, ...).
- **Branch**: a line of revisions with one **Draft**. A new branch forks from a Head or a revision of another branch
  and never sees that branch's later changes.
- **Draft**: every write goes here. `commit` turns it into a new revision; `revert` drops it. A commit or revert can
  take only part of it (a table, a row, a field), or a named **change set** collected over time.
- **Revision**: an immutable snapshot of every table and row of the branch. Old revisions read exactly as they were.
- **Table**: a name and **one JSON Schema document** describing a row. The document may use shared **definitions**
  (`{ "$ref": "project:Money" }`) and **built-ins** the plugins ship: links, references and formulas are kinds written
  as `{ "$ref": "builtin:Link", "x-with": { "to": "categories" } }`, a file is `{ "$ref": "builtin:File" }`. Tables,
  their schemas and definitions are versioned like rows.
- **Row**: an id and JSON data that matches its table's schema. Every write makes a new **row version**; a row keeps a
  permanent identity, so a rename writes one row version and no link that points to the row.

```json
{ "type": "object", "additionalProperties": false,
  "required": ["title", "price", "category", "total"],
  "properties": {
    "title":    { "type": "string", "minLength": 1 },
    "price":    { "type": "number", "minimum": 0 },
    "category": { "$ref": "builtin:Link", "x-with": { "to": "categories" } },
    "total":    { "$ref": "builtin:Formula",
                  "x-with": { "result": { "type": "number" }, "expression": "price * 1.2" } } } }
```

A point to read from is an `At`: `{ branch: 'main', at: 'draft' }`, `{ branch: 'main', at: 'head' }` or
`{ rev: '12884901888' }`. Every read method takes one; every write method takes a branch name (it writes the Draft).

## Lifecycle of a change

```
 write ──► Draft ──► review ──► commit (whole, part, or change set) ──► revision
  put        │        diff                                              │
  patch      │        compare                                           ├─► fork / merge into another branch
  migrate    │        draft().changes                                   ├─► export as a package
  ...        └──────► revert (whole or part)                            └─► retention: squash, pin, purge
```

1. **Write** rows (`put`, `patch`, `batch`, ...) or schemas (`createTable`, `setSchema`, `migrate`) into the Draft.
   Each write is validated against the schema and passes through the plugins (links checked, formulas computed,
   files marked pending) in one transaction. Refusals are `EngineError`s with a stable `code`.
2. **Review** the Draft: `diff` is the quick summary (which rows and tables differ), `compare` the review (field by
   field, with why it changed, paged).
3. **Publish**: `commit` the whole Draft, a selection (`commit(branch, { select: [{ table, id }] })`) or a change set. The engine
   refuses a selection that would leave a broken state and names what to add.
4. **Share**: fork, merge between branches (three-way, field-level, with conflicts reported), export a revision as a
   package, import or apply a package elsewhere ([EXPORT.md](EXPORT.md)).
5. **Remove old history** when the host asks for it: retention policies, pins, squash, soft delete and purge
   ([RETENTION.md](RETENTION.md)).

## Long changes run as jobs

A schema migration over many rows, a change of many rows ([Limits](API.md#limits)), a big recompute of formulas, an
import or a purge runs as a **job** of its branch, inside the library: no extra process is needed. The job writes the
new state beside the Draft in short transactions. Row writes go on meanwhile and are replayed into the job; an import
or apply is the exception and refuses Draft writes on its branch until it ends (`job_pending`). The job then switches
the Draft over at once. A call that may start a job returns an operation `{ job?, done, result? }`: by default once
the job has ended (same result and refusals as a direct call); with `{ wait: false }` at once, and the host follows
`job(id)` (its kind, the method that started it; state, rows scanned, estimate, ETA). Jobs a write starts on the side
(index builds, big recomputes) are never waited for; the write names them in `pending`.

Every engine instance runs one worker that takes jobs from the database, with index builds in a loop of their own. Several instances share the queue: one
worker at a time holds a job, and another takes it when the holder stops renewing its lease. Details:
[OPERATIONS.md](OPERATIONS.md).

## Plugins

A plugin ships built-ins a schema uses by `$ref`. The engine ships four; pass the ones a host needs to `create`
(`create(url, [links, tableRefs, fieldRefs, formulas, files, system])`). There are no plugins of one's own in 1.0: the
type `Plugin` is opaque, its members are not part of the public contract.

| Plugin | Built-ins | What it gives |
|---|---|---|
| links (`links`, `tableRefs`, `fieldRefs`) | kinds `builtin:Link`, `builtin:LinkPair`, `builtin:TableRef`, `builtin:FieldRef` | references to rows, tables and fields that follow renames; removal policies; backlinks |
| formulas | kind `builtin:Formula` | stored computed fields, within a row, inside arrays and across rows through links |
| files | `builtin:File` | file descriptors, upload state, which projects hold which files (a demo of the contract) |
| system | `builtin:createdAt`, ... | read-only fields shown from the row's facts, never stored |

A plugin's public methods (`backlinks`, `upload`, ...) are on the handles of an engine created with it, and in their
type (`LinksApi`, `FilesApi`, `FilesAdmin`): `create` is typed by the plugins it is given.

## Audit

The audit module (`audit` from `@revisium/engine`, optional) keeps who did what, in tables of its own: a journal of calls
(lifecycle, commits, merges, schema changes, job phases) and, at its finest level, who wrote each row. A record is
written in the transaction of the call it records. It answers `log`, `blame` (the last editor of a row), `history` with
writers, `editors` of a Draft or revision and daily `digests`; edits are kept for a window (90 days by default), and an
actor's id can be erased from every record. Without the module the engine notes nothing. Guide:
[audit](architecture/audit.md).

## Layers

```
 host service
     │  create(url, plugins, { admit })  →  Engine / Project handles
 ┌───▼──────────────────────────────────────────────────────────────┐
 │ api        handles, admission hook, request ids (idempotency)    │
 ├──────────────────────────────────────────────────────────────────┤
 │ features   rows (one write path) · schema · migration · draft    │
 │            (commit, revert, change sets) · refs · recompute · read│
 │            merge · compare/history · export/import · retention   │──► plugins (keyword hooks)
 ├──────────────────────────────────────────────────────────────────┤
 │ jobs       worker loop, generations, replay, switch, sweep       │
 ├──────────────────────────────────────────────────────────────────┤
 │ store      the only SQL: versions, queries, locks, jobs, history │
 └───▲──────────────────────────────────────────────────────────────┘
     │  contract (types only) and row-data (pure functions): leaves every layer and plugin may import
 PostgreSQL (one schema; no extensions)
```

Imports go only downward: `api → features → jobs → store`. `jobs` never imports a feature (features register their
job kinds). `contract` holds the public types and the plugin contract; `row-data` and `schema-model` hold pure functions
on row data and schema trees. One plugin-facing facility still lives in the base: the system-field keyword `x-sys`,
which reads, queries and indexes understand.

## Guarantees in one place

- Every Draft change is one transaction; a refused call changes nothing.
- Reads at one call see one consistent state (one snapshot), also while a job runs.
- Old revisions never change, except that retention may remove whole revisions when the host asks or a policy is set.
- Links hold the target's identity: renaming a row or table rewrites no referrer.
- A retried call with the same request id returns the first result and does nothing again.
- Plain PostgreSQL only: tested on PostgreSQL 17, 10k to 1M rows per table (numbers in [OPERATIONS.md](OPERATIONS.md)).
