# Plugins — the internal contract

**This page is the engine's internal contract, not a public API in 1.0.** The package ships its plugins (`links`,
`tableRefs`, `fieldRefs`, `formulas`, `files`, `system`) and the audit module; it does not export the authoring surface.
`Plugin` and `Recorder` are exported as opaque types: their members are not part of the public contract. This page is
for people who work on the engine and its shipped plugins. Users start with [OVERVIEW.md](../OVERVIEW.md#plugins).

A plugin owns **one schema keyword** (`x-link`, `x-formula`, …) and ships the **built-ins** that carry it. The base
finds the keyword in resolved table schemas and calls the plugin's hooks around every Draft change, inside the write
transaction. The base does not know what a plugin does.

Back to [How the engine works](../ARCHITECTURE.md). Code: `src/engine/runtime/plugin-host/` (the contract, what `ctx`
gives, the events and the recorder), `plugin-host/storage.ts` (owned storage), `calls/facts.ts` (the facts a recorder
takes), `src/plugins/authoring.ts` (what a plugin may import).

## Example: a slug plugin

A string field filled from a sibling field. The plugin owns `x-slug` and ships the kind `builtin:Slug`; a table uses it:

```json
{ "type": "object", "additionalProperties": false, "required": ["title", "slug"],
  "properties": {
    "title": { "type": "string" },
    "slug":  { "$ref": "builtin:Slug", "x-with": { "from": "title" } } } }
```

```ts
// inside the engine package (src/plugins/slug/slug.ts): the authoring surface is internal
import { EngineError } from '../../engine/foundation/types/types.ts';
import { fields, get, set, type Plugin } from '../../authoring.ts';

const KEYWORD = 'x-slug';
const slugify = (x: unknown) => String(x ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export const slugs: Plugin = {
  keyword: KEYWORD,
  derived: true,                                   // computed: a merge recomputes, never conflicts
  kinds: {
    'builtin:Slug': {
      version: 1,
      params: { required: ['from'], properties: { from: { type: 'string', minLength: 1 } } },
      node: (a) => ({ type: 'string', [KEYWORD]: { from: a.from } }),
    },
  },

  async prepare(_ctx, e) {                         // rows: fill every slug before validation
    if (e.kind !== 'rows') return;
    const slugFields = fields(e.nodes, KEYWORD);   // resolved nodes: the keyword the kind's node carries
    if (!slugFields.length) return;
    e.rows = e.rows.map((r) => ({
      ...r,
      data: slugFields.reduce((d, f) => {
        const from = (f.value as { from: string }).from;
        return set(d, f.keys, slugify(get(d, [...f.keys.slice(0, -1), from])));
      }, r.data),
    }));
  },

  async after(_ctx, e) {                           // schema: refuse what prepare cannot handle
    if (e.kind !== 'schema') return;
    for (const f of fields(e.nodes, KEYWORD))
      if (f.keys.includes('*')) throw new EngineError('unsupported', `builtin:Slug inside an array item: ${f.path}`);
  },
};
// create(url, [links, tableRefs, fieldRefs, formulas, files, system, slugs])
```

`put(…, { title: 'Hello, World' })` stores `{ title: 'Hello, World', slug: 'hello-world' }`. A table with the slug
inside an array item is refused at `createTable` with `unsupported`.

## The contract

A sketch, not compilable code: parameter and return types are shortened. The exact types are in
`src/engine/runtime/plugin-host/plugin.ts`.

```ts
interface Plugin<A extends object = object> {
  keyword: string;                                  // registered with Ajv as an annotation
  kinds?: Record<string, Kind>;                     // built-ins made by code: 'builtin:Link' -> Kind
  builtins?: Record<string, object>;                // built-ins stored as documents: 'builtin:File' -> document
  derived?: boolean;                                // its fields are computed in prepare: merge never conflicts on them
  edge?: 'value' | 'table' | 'field';               // its fields reference a row, a table or a field: the base does the rest
  reads?(ctx): Promise<ReadEdge[]>;                 // fields computed from other rows: the base recomputes them
  prepare?(ctx, e: Event): Promise<void>;           // before validation: may replace e.rows or e.schema
  before?(ctx, e: Event): Promise<void>;            // before the write: take locks
  after?(ctx, e: Event): Promise<void>;             // after the write, fresh snapshot: verify or follow up
  checkPartial?(ctx, moved: Moved[], other): Promise<void>;   // after a partial commit or revert
  beforeCommit?(ctx): Promise<void>;                // before a commit is made
  assets?(nodes, data): { key, url?, ... }[];       // resources outside the engine a row holds (export lists them)
  project?(nodes, rows): rows;                      // rows as read, from the row's own columns (pure)
  api?(base): A;                                    // public methods on every handle of an engine created with it
  storage?: Storage;                                // tables of its own (below)
}
```

**Kinds.** A kind is a built-in whose node the plugin's code makes from the use's arguments:
`{ version, params, typeSlot?, node(args) }`. `params` is an object schema; a property with `"x-slot": true` takes a
schema, any other a value. Ajv checks the arguments and applies their defaults before `node` is called; an argument
outside `params`, a missing required one or one that does not fit is `invalid_data`. The base puts the node in the
use's place, keeping its `x-id`, `title`, `description` and place in `x-order`. Validation, hooks, migrations, queries
and indexes see only the node; documents and logs keep the use as written. A kind is never a catalog row: it is not
seeded, exported or upgraded. Links, pairs, table and field references and formulas are kinds:
[links.md](links.md), [formulas.md](formulas.md).

**Built-in documents.** A stored definition with `"x-definition": { "version": n }`, fixed `x-id`s and the keyword in
its body (`builtin:File`, the system fields). It is seeded into every new project and exported with it; a newer version
reaches a project through `upgrade(branch)`. Rows of a table using another version never reach `prepare`
(`upgrade_required`), so a plugin handles the newest shape only. Either version changes only when the data its fields
store changes shape. Dialect and versions: [schemas.md](schemas.md).

## Hooks and their order

Within one change, the base runs each hook in this order of owners: the built-ins version check, references, declared
indexes, then the plugins in the order given to `create`.

| Change | Order |
|---|---|
| put, putMany, patch, batch, `ctx.write` | `prepare(rows)` → validate → `before` → write → `after` |
| rename, remove, renameTable, deleteTable | `before` → write → `after` |
| createTable | `prepare(schema)` → resolve refs → compile → `before` → write → `after` |
| migrate, upgrade (jobs) | at the start, each changed schema through `prepare(schema)` → compile → `before` → write → `after`; then rows in steps, each its own transaction, through the row order at the job's generation |
| bulk, recompute (jobs) | rows in steps through the row order at the job's generation; a bulk step's removals all staged, then verified |
| commit | lock the branch exclusively → `beforeCommit` (`ctx.p` = the Draft) → revision |
| commit with `select` | versions moved → merged field rows through `prepare(rows)` and validation → `checkPartial` → `beforeCommit` (`ctx.p` = the new revision) |
| revert with `select` | versions moved back → merged field rows through `prepare(rows)` and validation → `checkPartial` |
| merge | catalog, then rows per table through `prepare(rows)` → validate → `before` → write; removals; then every `after` |
| a read | `project`, after references show ids |

A migration's rows go through the row hooks only when a plugin with `prepare` has its keyword in the new schema.
`preview` runs the migrate order and rolls back. More dependants of a write than [Limits](../API.md#limits) allows in the call make a recompute job.

**Events** (`e.kind`):
- `rows` `{ table, schema, nodes, rows: { id, uid?, data, note? }[], by?, restore?, before? }`. Data is in stored form: a
  reference holds the row's uid. `by` is the keyword of the plugin whose own write this is; `restore` marks a package's
  rows. A plugin may set a row's `note`, stored and versioned with the row.
- `row` `{ table, id, to | null, before? }`: a rename or removal; `before` lists all rows removed with it.
- `table` `{ table, to | null }`: a table renamed or deleted.
- `schema` `{ table, schema, nodes, ops?, was? }`: createTable, a migration, a merge; `was` is the tree before.

`prepare(schema)` gets the schema as written, a kind as its use `{ $ref, 'x-with' }`. Every other hook gets it with refs
resolved. A plugin that rewrites its arguments writes them into `x-with` of the use with `rewith`. Schemas, trees and
nodes handed to hooks are cached and read-only.

## What `ctx` gives

| Member | What |
|---|---|
| `p` | the point: the locked Draft for writes; inside a job, the job's generation |
| `tables()` | the tables visible at `p`: `{ name, uid, schema, raw, nodes, version }` |
| `store` | typed reads at `p`: `byId`, `byUid`, `byValue`, `referring`, `absent`, `names`, `lastNames`, `counts`, `referrers`, `everHeld`, `writtenMatching` |
| `versions(table, uids)` | the version tokens these rows show, as a row write returns them |
| `write(table, rows, by?)` | rows through the whole write path, nested in the running change |
| `setSchema(name, edit)` | a table's or definition's schema edited: a new catalog version, no data migration |
| `enqueue(job)` | a job in this transaction; jobs with one key coalesce while new |
| `lock(keys \| null, exclusive?)` | advisory locks for this transaction (none inside a job); `null` locks the whole Draft |
| `own(storage)` | the plugin's own store in this transaction |
| `refs` | references at `p`: `referrers`, `counts`, `references`, `linksFrom`, `dependants`, `edges` |
| `job?` | the running job; a plugin does not branch on it |

## What a hook may and may not do

- **Read rows** only through `ctx.store` and `ctx.refs`. **Write rows** only through `ctx.write` and schemas only
  through `ctx.setSchema`. A hook gets no transaction object.
- **SQL** only in the plugin's own `store/` folder, through `ctx.own`, over its own tables and the core tables the SQL
  gate allows ([owned storage](#owned-storage)).
- **No state.** One plugin object serves every engine and project; `api` returns closures over one handle.
- **No locks of its own** except `ctx.lock` in `before`, and **no job branching**: the base runs hooks the same way in
  a job (at its generation, without locks) and outside it.
- **Refuse by throwing** an `EngineError`: the whole call rolls back.
- The base refuses a plugin keyword written in a table's or definition's document (`invalid_data`), and one inside a
  union arm, a dictionary value or a recursion (`unsupported`).

## Owned storage

A plugin or the audit module may own tables: `storage` in the plugin.

A sketch, not compilable code: parameter types are left out. The exact type is in `src/engine/runtime/plugin-host/storage.ts`.

```ts
type Storage<S> = {
  name: string;                       // its stamp in table `format`, the prefix of every table it owns
  format: number;                     // the format its code reads and writes
  ddl: string;                        // its tables and indexes at `format`
  upgrades?: Record<number, string>;  // n → n + 1: SQL run on a database stamped n
  open(q, p?): S;                     // its typed store over the transaction's client
  jobs?: Record<string, (c, job) => Promise<boolean>>;   // upkeep steps (job kind `owner`): true = done
  admin?(base): object;               // its methods on the root handle only
  reset?(): void; switched?(q, job); cleaned?(q, job); purged?(q, gone);   // lifecycle, below
};
```

- **The table gate.** An owner's SQL names only its own tables and the core tables of the storage contract: `project`,
  `branch`, `lineage`, `rev`, `ver`, `job`. The table gate (`tools/sql-gate.ts`) checks it. A core format change to one of those is a step
  for every owner.
- **Stamps and upgrades.** `init` checks every owner's stamp first; any refusal means nothing runs. Then, per owner, it
  runs `ddl` (no stamp) or `upgrades` from the stamp (a lower one), and raises the stamp, all in one transaction. A
  stamp above `format`, a missing step, tables of an owner the engine was created without, or two owners of one name
  are `unsupported`. The check at first use: [projects.md](projects.md#the-format-check-at-first-use).
- **Lifecycle.** `switched` and `cleaned` run in the transaction of a job's switch or cleanup, `purged` in a purge's
  last step, `reset` after the test reset. Upkeep steps run as keyed jobs of kind `owner`, one call per transaction
  until a step returns true.

## Root methods

A plugin adds methods to handles in two ways:
- `api(base)` returns methods for **every handle**, bound to its project. `base` gives `read(at, fn)` (one snapshot),
  `write(branch, fn, exclusive?)` (a locked Draft transaction, admitted like any write), and `query` / `call` over owned
  storage. Export the methods' type and type the plugin by it (`Plugin<LinksApi>`): `create` is typed by its plugins.
- `storage.admin(base)` returns methods for the **root handle only**, such as the files plugin's `freed`,
  `forgetFreed` and `usage(projects?)`; the plugin's second type names them (`Plugin<FilesApi, FilesAdmin>`). A root
  method wins over an every-handle method of the same name, in the type too (the root's `usage`).

Both are guarded like every method: the host's hook is asked first, and a request id replays a `call`.

## The recorder

`create(url, plugins, { audit })` takes a `Recorder`: `{ storage, takes(kind), record(q, call, facts, queue), api(base) }`.
The engine notes facts of the kinds `takes` accepts and hands them to `record` before each write transaction commits.
`api` returns `{ project, engine }`: the `audit` member of every project handle and the root's own (its admin methods
included), typed by `Recorder<AuditApi, AuditAdmin>`. Facts and the flush rule:
[audit.md](audit.md#facts-and-where-each-is-noted).

## The shipped plugins

| Plugin | Keyword | Built-ins | Hooks used |
|---|---|---|---|
| `links`, `tableRefs`, `fieldRefs` | `x-link`, `x-table`, `x-field` | kinds `Link`, `LinkPair`, `TableRef`, `FieldRef` | `edge` and `api` only; the base's references do the work ([links.md](links.md)) |
| `formulas` | `x-formula` | kind `Formula` | `prepare`, `after`, `checkPartial`, `reads` ([formulas.md](formulas.md)) |
| `files` (demo) | `x-file` | document `File` | `prepare`, `beforeCommit`, `assets`, `api`, owned storage ([files.md](files.md)) |
| `system` | `x-sys` | documents `createdAt`, `updatedAt`, `id`, `version` | `prepare` strips them, `project` shows them, `after` refuses them in array items |

The keyword `x-sys` is also read by the base: validation, queries, sorts and index keys treat it as a row column.

## Guarantees

- A hook that throws rolls back the whole call: nothing of it is kept.
- A kind in a union arm, a dictionary value or a recursion is refused.
- A plugin keyword, an unknown, missing or ill-typed argument are refused.
- `init` makes and stamps every owner; a second `init` and a second engine change nothing.
- An upgrade runs each step once, in order; a failing step rolls back every owner, stamps too.
- A higher stamp, a missing step, an unknown owner, an earlier engine format are refused before anything runs; shared
  names fail `create`.

## Limits

- Not a public API in 1.0: no plugin or recorder of one's own.
- No read hook beyond `project`: no signed URLs, no values computed on read from other rows.
- A definition no table uses is not seen by hooks. The base's rewrite of link targets on `renameTable` covers it; a
  plugin's rewrite in `prepare(schema)` does not.
