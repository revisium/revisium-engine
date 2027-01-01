# Revisium engine — code map: plugins, schema builder, audit, tests

The rest of the package around the base, for people who work on the engine.

Code map pages: [the base](code-map.md), [how the base works](code-map-rules.md),
[plugins, schema builder, audit, tests](code-map-plugins.md).

## Layout

```
src/index.ts         the package's one entry point: re-exports only (see Package)
src/extensions/      around the base: the plugins and the audit module, both built on contract.ts
  contract.ts          the contract the shipped plugins and the audit module import (re-exports of the base)
src/extensions/plugins/links/
                       x-link, x-table, x-field ([links.md](links.md)); entry index.ts (re-exports only)
  plugin.ts            the plugins `links`, `tableRefs`, `fieldRefs`: a keyword, its edge, its kinds
  kinds.ts             the kinds builtin:Link, LinkPair, TableRef, FieldRef: their arguments and the node each writes
  api.ts               LinksApi: backlinks, backlinkCounts, linksFrom, references over the base's references, paged
  kinds.test.ts        unit tests of kinds.ts
src/extensions/plugins/formulas/
                       x-formula ([formulas.md](formulas.md)) over @revisium/formula; entry index.ts (re-exports only)
  plugin.ts            the plugin `formulas`: prepare (rows computed, unchanged expressions followed), reads, after,
                       checkPartial
  model/               what every stage shares: kind.ts (the keyword, the kind builtin:Formula, the formula nodes by
                       identity), places.ts (keys as the library's steps and places and back, the base's path form, a
                       node at a place, a field within another by steps), tables-at-point.ts (the tables at a point, their
                       links), language.ts (an expression parsed, what it reads), errors.ts (invalid_data, unsupported)
  compile/             a schema's formulas as the library's row document: types.ts (a table schema as ValueType,
                       links and referrers marked `outside`), fields.ts (a formula field's refusals and fallback),
                       compile.ts (the row document per schema tree and tables, its refusals), graph.ts (cycles by
                       field across tables, the reads that leave a row; a bounded cache), edges.ts (the read edges)
  compile/graph.test.ts
                       unit test of the graph cache bound
  rows/                computing rows: compute.ts (each row's values, fallbacks and note, in slices when a table reads
                       backwards), evaluate.ts (rounds until nothing is lacking), fetch.ts (the linked rows and the
                       referrers lacking, one read per kind), library-input.ts (what the library is given: a fetched row,
                       the referrers in creation order or by a field, the cap), order.ts (the order of values: none first,
                       texts by code point)
  saves/               a schema save: follow.ts (moved fields renamed in unchanged expressions), identity.ts (what each
                       read reaches, by x-id), rename-table.ts (a renamed table in `@referrers(…)`), after.ts (the checks
                       after a save: cycles, compile, a removed field in use, an unchanged expression bound anew)
  partial/             check.ts (a partial commit or revert: rows whose stored values no longer match, the rows to
                       select too), differ.ts (the rows a moved row reads that differ between the sides)
src/extensions/plugins/files/
                       x-file ([files.md](files.md)); entry index.ts (re-exports only)
  files-plugin.ts      FilesPlugin, `filesPlugin(version)` and `files`: prepare (the rows with kept files on a write, with
                       restored files on an import), beforeCommit, assets, api, storage
  file-version.ts      FileVersion: one version of builtin:File, its document and its members; a file value, a new
                       pending file
  file-documents.ts    the documents of builtin:File, versions 1 to 3, and each version's blank members
  file-value.ts        FileValue: one file in a row, its states (pending, uploaded, held), its url; Info, FileData
  known-files.ts       KnownFiles: the files a row's stored versions or the project's holds know, uploaded wins; the
                       files no stored version shows
  file-upload.ts       FileUpload: one `upload`, the file marked uploaded through the row write, its refusals, its hold
  row-files.ts         the file values of a row at every x-file path; an asset (export's files.ndjson entry) per file
  pending-uploads.ts   beforeCommit: the paths of pending files, the refusal `upload_pending` naming the rows
  table-named.ts       a table of the point by name (not_found)
  files-api.ts         FilesApi and FilesProjectApi: `upload`, `usage` on each handle
  files-admin.ts       FilesAdmin and FilesAdminApi (root only): `freed`, `forgetFreed`, `usage`
  files-storage.ts     FilesStorage, the owned storage `files`: its tables, staged holds promoted at a package job's
                       switch, released at its cleanup, a purged project's released
  file-holds.ts        FileHolds, the store a hook opens (`own(storage)`): holds, freed keys, usage; a freed key takes
                       no hold
  store/               holds.ts (file-key holds by project, staged by a job, locked in key order; their release into
                       `freed`; usage), freed.ts (freed keys and forgetting them), schema.sql (its tables)
  row-files.test.ts    unit tests of row-files.ts
src/extensions/plugins/system/
                       x-sys (API.md §14): shown on read, never stored; entry index.ts (re-exports only)
  plugin.ts            the plugin: strips the fields in prepare, checks a saved schema in after, shows them in project
  builtins.ts          builtin:createdAt|updatedAt|id|version, the documents it ships
  fields.ts            the system fields of a node tree and the depth each is projected from; none inside array items
  rows.ts              a write's data without them; a read's data with the row version's facts (its columns, `version`)
  schema-checks.ts     a saved schema's refusals: inside array items, a field turned into or from a system field
  rows.test.ts         unit tests of rows.ts
src/schema-builder/  the schema builder: s.string()... -> the JSON Schema document; s.Infer; s.edit keeps x-ids;
                       entry index.ts (re-exports only)
  builder.ts           `s`: the scalar, object, array, dictionary and union fields, the kinds' uses, def, local, table,
                       edit; File (File@3 as read)
  use.ts               class Use: a node and what its value is (optional, computed, indexed paths); `use` of a kind;
                       the row types Any, Shape, Obj
  field.ts             class Field: the chainers of a plain node (default, nullable, min, max, pattern, formula, param)
  definition.ts        class Def: a definition, its `$ref` use and arguments; the slots it declares
  table.ts             the root keywords a table and an edit share (`x-indexes` in normal form, `$defs`); class Table
  editor.ts            class Editor and `edit`: move, add, remove, change of a stored document by path
  shape.ts             an object node of a shape, its indexed paths, the text form of a path
  types.ts             Json, Keys, Scalar
  shape.test.ts        unit tests of shape.ts
  builder.test.ts      unit tests of the builder and the editor against hand-written documents
  builder-types.test-d.ts
                       the row types (`s.Infer`), checked by tsc only (not a Vitest test file)
src/extensions/audit/
                       the audit module (`audit`, from the package root): a recorder of the facts the base notes; levels, the journal
                       (events, edits), the writer join (blame, history, editors), windows and the cut with digests, erase;
                       entry index.ts (re-exports only)
  recorder.ts          `audit({ level, keep })`: the level held, what it takes, `record` (a call's records, the hourly cut)
  levels.ts            the levels and a settable one
  keep.ts              the windows a host may set, the fallback, one step of the cut
  api.ts               AuditApi and its types: log, blame, history, editors, digests on a project handle
  admin.ts             AuditAdmin: the root's member, log of any project, level, erase, windows, cut
  recording/           recorded-ops.ts (the op table: the level each op is recorded from and the detail its event
                       keeps), facts-to-records.ts (a call's events, its own by the op table, one per job phase and
                       squash, and its edits)
  store/               owned-storage.ts (the owned storage `audit`: its tables and the cut job), open-store.ts (the
                       store a hook opens, `own(storage)`: the reads, writers, editors, log, digests, erase, windows),
                       journal.ts (the records a call keeps, its actor), log.ts (log and digests by project), edits.ts
                       (the writer join, editors), cut.ts (the cut, the windows stored), actors.ts (erase),
                       fragments.ts (an actor as `by`, an ISO time, a table's name), reads.ts (the core tables it
                       reads: dated rows, a row's versions), schema.sql (its tables, storage `audit`)
  facts-to-records.test.ts
                       unit tests of facts-to-records.ts
test/                the suite: DSL chains against a model, invariants, random chains, scenarios
```

## Schema builder

`src/schema-builder/` is outside the base: scripts write schemas with chaining, and the result is always the plain document the
engine stores. The engine never imports it, and it has no runtime dependencies.

```ts
import { s } from '@revisium/engine';
const money = s.def('Money', { amount: s.number().min(0), currency: s.string().default('').param('currency') });
const address = s.def('Address', { street: s.string(), city: s.string() });
const products = s.table({
  name: s.string().min(1).index(), qty: s.integer().default(0), price: money.with({ currency: s.enum(['EUR']) }),
  total: s.number().formula('price.amount * qty'), supplier: s.link('suppliers', { nullable: true, onRemove: 'clear' }),
  tags: s.array(s.string()), note: s.string().optional(), cover: s.file(), created: s.sys.createdAt(),
  from: address, stops: s.array(address),   // a definition used directly: { "$ref": "project:Address" }
}).search();
type Product = s.Infer<typeof products>;   // total and created are readonly, note is optional
await project.createDefinition('main', money);       // builder objects as they are: { name, schema } / { schema }
await project.createDefinition('main', address);
await project.createTable('main', 'products', products);
const read = await project.schema({ branch: 'main', at: 'draft' }, 'products');
await project.setSchema('main', 'products', s.edit(read, (t) => t.move('name', 'title').add('sku', s.string().default('')).remove('tags').change('qty', (f) => f.max(100))));
```

- Each method sets one keyword (`min` → `minLength`/`minItems`/`minimum` by type, `index` → an `x-indexes` entry) or
  writes one use: `link` → `builtin:Link` (a list: `builtin:LinkPair`), `tableRef`, `fieldRef`, `formula` →
  `builtin:Formula` (the chain before it is the `result` slot), `file` → `builtin:File`, `def.with` → `$ref: project:`
  + `x-with`. A use takes only `title`, `description`, `optional`, `index`.
- A definition used as a field, as array items or with a chained method is its `$ref` (`project:<name>`), never a copy
  of its document; `def.with(args)` binds its parameters; a local one is `s.local(def)` with `.defs(def)`.
- The engine's methods take the builder's objects as they are (`createTable`, `setSchema`: `{ schema }`;
  `createDefinition`, `setDefinition`: `{ name, schema }`).
- The builder never writes `x-id` or `x-order`: the engine assigns ids and takes the declaration order.
- `nullable()` widens one type to `[type, "null"]` (an enum also gets `null` among its values) and adds a `null` arm to a
  union; any other node is an error. `formula(expression)` keeps the chain's `title` and `description` on the use.
- `.index()` on a field is an entry of that one field; `s.table(...).index(paths)` is one entry over several, `.search()`
  the search entry. Entries are kept in the engine's normal form (distinct, sorted by their JSON text).
- The editor's paths are text (`a.b`, `a[]`). `move` puts a node under any parent, required as it was (under the same
  parent: in its place); `add` and `change` bring the entries of the field's `.index()` marks, `remove` drops the
  entries naming the field; `change` passes the stored node (optional when not required) and keeps its `x-id`, so a
  new type is a cast. A path whose parent is not there is an error, and so is a `move` or `change` of an
  absent field; `remove` of an absent field changes nothing.
- `s.edit(read, fn)` is pure: it changes a document as `schema()` or `definition()` read it (every untouched node, a
  moved one and a changed one keep their `x-id`) and returns `{ name, schema, expect }` for `setSchema` /
  `setDefinition`. The engine derives the migration and refuses the save (`conflict`) when the document changed since
  the read.

## Package

`package.json` names the package `@revisium/engine`: ESM only, built by `tsc -p tsconfig.build.json` into `dist/`
(no source maps), which is all the tarball ships besides the README and the license. It has one export, `.` →
`dist/index.js` with its declarations, and a deep import (`@revisium/engine/plugins`, any file)
fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`. `src/index.ts` only re-exports:
- `create` (also the default export), the public types of `src/engine/foundation/types/` by name, `EngineError`;
- the plugins `links`, `tableRefs`, `fieldRefs`, `formulas`, `files`, `filesPlugin`, `system`, their `LinksApi`,
  `FilesApi`, `FilesAdmin`;
- `Plugin` and `Recorder`, opaque types (their members are not public in 1.0); the rest of `src/extensions/contract.ts`
  (the helpers, the hook and store types, the recorder's facts) stays inside;
- the schema builder `s`, its types as `SchemaTable`, `SchemaField`, `SchemaDef`, `SchemaUse`, `SchemaEditor`, and the
  audit module (`audit`, its types; its `Revision` as `AuditRevision`).

`bench/consumer.ts` asserts the exact list of runtime exports and that an import of each dropped name fails. Importing the root sets nothing up: plugins and the audit module
stay plain values until `create` takes them; the base reads its modules' `tables.sql` and the files plugin its own `schema.sql` as they load.

Each `store/tables.sql` of the base ships beside the `store/*.js` that reads it: the build copies each `.sql` file into `dist/`
(`tools/copy-sql.mjs`). Tests and benches import the root by the package name (a package imports itself) and get the
sources, with no build, through the export condition `@revisium/source` (`customConditions` in `tsconfig.json`,
`--conditions=@revisium/source` for node and tsx). Consumers never set it.

## How a plugin attaches

`create(url, [links, formulas, files])`. The base registers `keyword` with ajv. For each Draft change it calls `prepare`
(change rows or schema before validation) → `before` (locks) → write → `after` (verify or follow up) in the same
transaction. It calls `beforeCommit` before a commit (`init` runs a storage owner's `ddl` when it has no stamp:
[owned-storage.md](owned-storage.md)), and merges `api` (`backlinks`,
`upload`) into the engine. `create` is typed by its plugins, so those methods are in the handle's type only when the
plugin is passed. Contract: [plugins.md](plugins.md).

## Run

```
pnpm install --frozen-lockfile             the dependencies; Node.js 24 or later
docker compose up -d                       PostgreSQL 17 on localhost:5480 (docker-compose.yml), the default PG_URL;
                                           durability off, a test server only
pnpm test                                  the static checks, the suite and the consumer check; the random corpus
                                           only with RANDOM_CORPUS=1
pnpm run check                             the static checks: tsc, the module gate, the table gate, fmt:check, lint,
                                           check:names, check:codemap
pnpm exec vitest run                       the suite (vitest.config.ts): the unit tests in src/ and test/, 4 lanes
pnpm exec vitest run --maxWorkers 2        the suite on 2 lanes
pnpm run test:coverage                     the suite with coverage of src/: coverage/lcov.info, read by SonarCloud
pnpm exec vitest run --shard=1/2           half of the suite's files, as the first CI shard runs them
pnpm run test:random                       the random corpus (test/random/, a file per seed), not in the default run
RANDOM_CORPUS=1 pnpm test                  everything, the random corpus included
pnpm exec vitest run test/chains/rows.test.ts
                                           one test file (a path or a part of one)
pnpm run build                             dist/: the compiled package and its declarations
pnpm run consumer                          the packed package installed, typechecked and run by a clean consumer
pnpm run check:structure                   the module gate: .dependency-cruiser.cjs
pnpm run bench:scale -- <mode> [N]         the scale bench; the other benches: bench/README.md
```

A lane is a Vitest worker. Each test file of `test/` runs on its lane's database, `<TEST_DB_PREFIX>_l<n>` (default
`test`), made afresh before the file (`test/harness/lane-database.ts`); the run drops the lanes' databases when it
ends. An engine holds up to 10 connections: with 4 lanes the suite peaks near 40 of the server's 100. The environment:

- `PG_URL`: the server, without a database (default `postgres://postgres:engine@localhost:5480`, docker-compose.yml).
- `POOLER_URL`: optional. The engine connects through it (PgBouncer, transaction mode); the tests' own side connections
  (`SIDE_URL`) and the database setup stay direct, and the tests that need a direct engine connection are skipped.
- `TIME_FACTOR`: multiplies the tests' timing bounds (2 on the 2-vCPU CI runners).
- The consumer check (`pnpm run consumer`) runs on `DATABASE_URL`, default the `bench` database of `PG_URL`.

CI (`.github/workflows/ci.yml`) runs what `pnpm test` runs as parallel jobs, each with its own PostgreSQL 17 with the
settings of docker-compose.yml (`.github/actions/postgres`):

- `checks and consumer check (Node 26)`: `pnpm run check`, then `pnpm run consumer`.
- `suite 1/2` and `suite 2/2 (Node 26)`: the suite in two shards (`--shard`), each with coverage and the blob reporter.
- `coverage and SonarCloud`: after both shards, `vitest run --merge-reports --coverage` merges their reports, prints
  the suite's totals and the coverage, and writes coverage/lcov.info; SonarCloud reads it.
- `consumer check (Node 24)`: the consumer check on the oldest supported Node.js.

The random corpus runs in its own workflow, `.github/workflows/nightly.yml` (`random corpus (Node 26)`), with its own
PostgreSQL 17 of the same settings: every night on `next` (`schedule`; GitHub starts a scheduled run on the default
branch, so the job checks out `next`), and on any ref by hand (`workflow_dispatch`). The scheduled run is to check out
`master` instead of `next` later. The corpus is not in the coverage SonarCloud reads.
