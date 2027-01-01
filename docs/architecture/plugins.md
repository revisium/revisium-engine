# Plugins — the internal contract

**This page is the engine's internal contract, not a public API in 1.0.** The package ships its plugins (`links`,
`tableRefs`, `fieldRefs`, `formulas`, `files`, `system`) and the audit module; it does not export the authoring surface.
`Plugin` and `Recorder` are exported as opaque types: their members are not part of the public contract. This page is
for people who work on the engine and its shipped plugins. Users start with [OVERVIEW.md](../OVERVIEW.md#plugins).

A plugin owns **one schema keyword** (`x-link`, `x-formula`, …) and ships the **built-ins** that carry it. The base
finds the keyword in resolved table schemas and calls the plugin's hooks around every Draft change, inside the write
transaction. The base does not know what a plugin does.

Back to [How the engine works](../ARCHITECTURE.md). Code: `src/engine/runtime/plugin-host/` (the contract, what `ctx`
gives, the events), `src/extensions/contract.ts` (what a plugin may import). Owned storage and the recorder:
[owned-storage.md](owned-storage.md).

## Example: a slug plugin

A string field filled from a sibling field. The plugin owns `x-slug` and ships the kind `builtin:Slug`; a table uses it:

```json
{ "type": "object", "additionalProperties": false, "required": ["title", "slug"],
  "properties": {
    "title": { "type": "string" },
    "slug":  { "$ref": "builtin:Slug", "x-with": { "from": "title" } } } }
```

```ts
// inside the engine package (src/extensions/plugins/slug/slug.ts): the authoring surface is internal
import { EngineError } from '../../../engine/foundation/types/index.ts';
import { fields, get, set, type Plugin } from '../../contract.ts';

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

`checkPartial(ctx, moved, other)` sees both sides of a partial change: on a partial commit `ctx.p` is the new
revision and `other` the Draft; on a partial revert `ctx.p` is the Draft and `other` the Head. `moved` lists the tables
and rows whose state at `ctx.p` changed.

A migration's rows go through the row hooks only when a plugin with `prepare` has its keyword in the new schema.
`preview` runs the migrate order and rolls back. More dependants of a write than [Limits](../API.md#limits) allows in the call make a recompute job.

**Events** (`e.kind`):
- `rows` `{ table, schema, nodes, rows: { id, uid?, data, note? }[], by?, restore?, before? }`. Data is in stored form: a
  reference holds the row's uid. `by` is the keyword of the plugin whose own write this is; `restore` marks a package's
  rows. A plugin may set a row's `note`, stored and versioned with the row. `prepare` may replace `e.rows` (the rows of
  a write, of a migration, the merged rows of a partial commit or revert); a replaced row keeps the properties
  `prepare` does not edit, `uid` and `note` among them. On an `import` or `apply`, `ctx.p` is the job's generation,
  so `before` holds each row as the Draft held it before the change.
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
| `store` | typed reads at `p`: `byId`, `byUid`, `byValue`, `referring`, `absent`, `names`, `lastNames`, `counts`, `referrers`, `removedReferrers`, `removedAmong`, `everHeld`, `writtenMatching` |
| `versions(table, uids)` | the version tokens these rows show, as a row write returns them |
| `write(table, rows, by?)` | rows through the whole write path, nested in the running change |
| `setSchema(name, edit)` | a table's or definition's schema edited: a new catalog version, no data migration |
| `enqueue(job)` | a job in this transaction; jobs with one key coalesce while new |
| `lock(keys \| null, exclusive?)` | advisory locks for this transaction (none inside a job); `null` locks the whole Draft |
| `own(storage)` | the plugin's own store in this transaction |
| `refs` | references at `p`: `referrers`, `counts`, `references`, `linksFrom`, `dependants`, `edges` |
| `job?` | the running job; a plugin does not branch on it |

`ctx.store` reads row versions at `p`. A field path is the plugin form (`a.b`, `a[]`, `a[].b`); its index serves the
reads by value. A value that is no uid is never a row's uid.

| Read | What |
|---|---|
| `byId(tbl, ids)` | the rows of table `tbl` with these ids, in id order |
| `byUid(uids)` | the rows with these uids; a removed one has id null |
| `byValue(tbl, paths, values, cap?)` | rows whose field at one of `paths` holds one of `values` (an array field: in any item): any `cap` of them, or all in id order without a cap or with `cap` 0 |
| `referring(tbl, path, values, limit)` | per value, the first `limit` rows in id order whose scalar field `path` holds it, with uids, notes and creation times: the caller puts them in creation order (`created`, then `uid`) |
| `absent(tbl, uids)` | the uids that are no live row of `tbl` |
| `names(uids)` | the ids these rows have at `p` |
| `lastNames(uids)` | the last id each row held on any branch of the project: the name of a row gone at `p`, for a refusal |
| `counts(refs, id, cap?)` | per field, the rows holding `id`, counted up to `cap`; a row holding it twice in an array counts once |
| `referrers(refs, id, after?, limit?)` | rows holding `id` in one of the fields, after `after`: tables in the order they first appear in `refs`, then id, then path; `after` skips the tables whose name sorts before its table, so pages follow table names only when `refs` is sorted by table |
| `removedReferrers(gone, of)` | for removed rows (`gone`: a statement of their uids, joined, never listed), in one statement: `rows`, the rows holding one of them in an `of.repairing` field with `of.repaired` (uids), each counted once; `subjects`, the rows holding them in an `of.restricting` field, as a removal in the call names them (the first `of.cap + 1` removed rows held, in id order); when they refuse (a subject, or more than `of.cap` rows), `first`, the first removed row's id; else `holders`, each row to repair (table, id, uid; at most `of.cap`), in the order a removal in the call writes them |
| `removedAmong(gone, uids)` | of `uids`, those of removed rows (`gone`, as above) |
| `everHeld(tbl, ids)` | id and data of every stored version of these rows on any branch; not another job's generation |
| `writtenMatching(tbl, jsonpaths)` | ids of rows written at `p` whose data matches one of the jsonpaths, in id order |

## What a hook may and may not do

- **Read rows** only through `ctx.store` and `ctx.refs`. **Write rows** only through `ctx.write` and schemas only
  through `ctx.setSchema`. A hook gets no transaction object.
- **SQL** only in the plugin's own `store/` folder, through `ctx.own`, over its own tables and the core tables the SQL
  gate allows ([owned storage](#owned-storage)).
- **No state.** One plugin object serves every engine and project; `api` returns the methods of one handle.
- **A class or an object.** The base calls each hook and storage member on its plugin or storage object, so a class
  instance's `this` holds.
- **No locks of its own** except `ctx.lock` in `before`, and **no job branching**: the base runs hooks the same way in
  a job (at its generation, without locks) and outside it.
- **Refuse by throwing** an `EngineError`: the whole call rolls back.
- The base refuses a plugin keyword written in a table's or definition's document (`invalid_data`), and one inside a
  union arm, a dictionary value or a recursion (`unsupported`).

## Owned storage

A plugin or the audit module may own tables: `storage` in the plugin. The contract, `init`'s stamps and upgrades,
upkeep jobs and the recorder: [owned-storage.md](owned-storage.md).

## Root methods

A plugin adds methods to handles in two ways:
- `api(base)` returns methods for **every handle**, bound to its project. `base` gives `read(at, fn)` (one snapshot),
  `write(branch, fn, exclusive?)` (a locked Draft transaction, admitted like any write), and `query` / `call` over owned
  storage. Export the methods' type and type the plugin by it (`Plugin<LinksApi>`): `create` is typed by its plugins.
- `storage.admin(base)` returns methods for the **root handle only**, such as the files plugin's `freed`,
  `forgetFreed` and `usage(projects?)`: [owned-storage.md](owned-storage.md#rules).
- Either returns an object of functions or a class instance. Of an instance the handle takes its methods, bound to it,
  and not its fields.

Both are guarded like every method: the host's hook is asked first, and a request id replays a `call`.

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
- A row `prepare` replaces keeps every property `prepare` does not edit, `uid` and `note` among them.

## Limits

- Not a public API in 1.0: no plugin or recorder of one's own.
- No read hook beyond `project`: no signed URLs, no values computed on read from other rows.
- A definition no table uses is not seen by hooks. The base's rewrite of link targets on `renameTable` covers it; a
  plugin's rewrite in `prepare(schema)` does not.
