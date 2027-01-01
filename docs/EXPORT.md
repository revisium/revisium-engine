# Export, import, apply

An export writes **one committed revision of one project as a folder**: a package. `import` loads a package into an
empty project; `apply` delivers it to a project that already has content. Both end as uncommitted Draft changes, so
the result is reviewed and committed like any edit.

Back to [How the engine works](ARCHITECTURE.md). Methods and refusals:
[API reference §15](API.md#15-export-import-apply). Files in a package: [the files plugin](../src/extensions/plugins/files/README.md#rules).

## Example: a copy, then a release

```ts
import { create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!);
await engine.init();
await engine.createProject('shop');
const shop = await engine.project('shop');
await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['title'],
  properties: { title: { type: 'string' } },
});
await shop.put('main', 'products', 'lamp', { title: 'Lamp' });
await shop.commit('main');
const digest = await shop.export({ branch: 'main', at: 'head' }, '/backups/shop-r2'); // 'sha256:…'

await engine.createProject('copy');
const copy = await engine.project('copy');
await copy.import('main', '/backups/shop-r2', digest); // a job; the call waits for it by default
await copy.commit('main');                             // the diff showed the table and its row as added

await copy.put('main', 'products', 'gift-card', { title: 'Gift card' }); // only the copy has it
await copy.commit('main');
await shop.put('main', 'products', 'lamp', { title: 'Desk lamp' });
await shop.commit('main');
const next = await shop.export({ branch: 'main', at: 'head' }, '/backups/shop-r3');
const { result } = await copy.apply('main', '/backups/shop-r3', next);
// result.rows.products = { lines: 1, added: 0, adopted: 0, changed: 1, removed: 0 }
// the copy's Draft: gift-card { title: 'Gift card' }, lamp { title: 'Desk lamp' }
await copy.commit('main');
```

## The folder

```
shop-main-r12/
  manifest.json                  the entry point: what is inside, sizes, checksums. Written last: no manifest = no package
  catalog.ndjson                 one line per definition and per table: its schema document, as stored
  rows/categories/00001.ndjson   one line per row, in id order; a new numbered piece every 10,000 rows
  rows/products/00001.ndjson     every table has at least one piece, an empty table an empty one
  files.ndjson                   one line per file in use: its description and where to fetch it
  blobs/sha256/ab12…             the bytes of the files, only when the host adds them (below)
```

NDJSON is one JSON object per line, so export writes a package of any size as a stream. Import and apply read one part
at a time, each whole: a table piece, or the file list with every file of the package.

## manifest.json

```json
{
  "format": "revisium.export", "version": 3,
  "source": { "project": "shop", "branch": "main", "revision": "12884901888", "committedAt": "2026-12-18T09:30:00.000Z" },
  "parts": [
    { "path": "catalog.ndjson", "kind": "catalog", "lines": 9, "size": 6410, "digest": "sha256:1f0c…" },
    { "path": "rows/categories/00001.ndjson", "kind": "rows", "table": "categories", "n": 1, "lines": 12, "size": 1924, "digest": "sha256:77ab…" },
    { "path": "rows/products/00001.ndjson", "kind": "rows", "table": "products", "n": 1, "lines": 1200, "size": 402113, "digest": "sha256:c3d9…" },
    { "path": "files.ndjson", "kind": "files", "lines": 37, "size": 9120, "digest": "sha256:5e21…" }
  ],
  "files": { "count": 37, "size": 91234567 }
}
```

The sha256 of `manifest.json` is **the package's digest**, `"sha256:<hex>"`: `export` returns it, `import` and `apply`
ask for it. The same revision exported twice with the same options gives the same bytes. An engine reads only packages
of its own format version; any other is `unsupported`.

## One row

A line of `rows/products/00001.ndjson`:

```json
{ "uid": "0b8c6c1e-4d2a-4f0e-9a51-7c1d2e3f4a5b", "id": "iphone-15",
  "createdAt": "2026-03-02T10:15:00.000Z", "updatedAt": "2026-12-01T08:00:00.000Z",
  "data": { "title": "iPhone 15", "category": "phones", "price": 999, "qty": 3, "total": 2997,
            "photo": { "fileId": "9f1c…", "status": "uploaded", "url": "/files/9f1c…", "size": 48211, "mimeType": "image/png", "hash": "sha256:ab12…" } } }
```

- `data` reads as `get` shows it: a link shows the id of its row (`"category": "phones"`), a formula shows its value
  (`total`).
- `uid` is the row's permanent identity. It stays the same when the row is renamed.
- `createdAt` and `updatedAt` sit beside `data` for every row, whether its schema shows them or not. `data` never holds
  a system field.

## One file

A line of `files.ndjson`:

```json
{ "fileId": "9f1c…", "digest": "sha256:ab12…", "size": 48211, "mimeType": "image/png",
  "urls": ["https://files.example.com/files/9f1c…"],
  "table": "products", "id": "iphone-15", "at": "/photo" }
```

`filesUrl` prefixes a relative url. When the bytes are in the folder, they are at `blobs/<digest>`, here
`blobs/sha256/ab12…`.

## How files travel

- **The engine's export writes descriptions only.** `files.ndjson` lists what to fetch, from where, how big, with which
  checksum. Bytes are an option of the host's export tool, which streams each file into `blobs/`. That changes neither
  the manifest nor the digest.
- **A file this installation already holds** (same `fileId`, checksum and size) is `uploaded` in the copy, which then
  holds it too. **Any other file** arrives `pending`, with its description kept and `url: ""`: the host fetches it
  (from `urls` or `blobs/`) and calls `upload` with the described checksum and size. Until then the file is pending, and a commit
  publishes it pending. Holds and freed keys: [the files plugin](../src/extensions/plugins/files/README.md#rules).
- A fetched file is an edit of its row, so that row's `updatedAt` becomes the time of the upload.

## What a package holds

| Kept | How |
|---|---|
| Tables, definitions, declared indexes | schema documents as stored, with the identity of every field (`x-id`) |
| Rows and their ids | every row of the revision |
| Links, table and field references | by name inside the package; inside the copy they follow renames again |
| Identities | every table and row has a `uid`, and it is required: a package is made by export, not by hand. The copy gets identities of its own; the same package imported again into the same project lands on the same rows |
| Timestamps | `createdAt` and `updatedAt` of every row |
| Formula values | written for readers; recomputed on import |
| Files | the description always; the bytes shared, fetched or carried (above) |

Not in a package:
- **History**: earlier revisions, the migration log, other branches. One revision in, one starting point out.
- **Drafts**: uncommitted changes, change sets, running jobs. A Draft cannot be exported (`unsupported`): commit first.
- The row `version` token: it names a stored version, so the copy has its own.
- Request ids, and everything the host owns: users, roles, tokens.

Export refuses (`unsupported`, naming table and row):
- a number JavaScript cannot hold exactly (an integer above 2^53): the package would change it;
- a property name that contains `.` or ends in `[]`, in a project that uses field references: the field's path would
  be ambiguous.

## Import

`import(branch, dir, digest)` loads a package into a project whose Draft has no change and whose tables and definitions
are only the built-ins; anything else is `invalid_state` (use `apply`). It runs as a job. A request id makes it safe to retry: the retry returns the
same job even when the folder is gone.

The package is checked whole before anything is kept:
1. the package: the manifest has that digest; the catalog, the file list and the pieces of every table are there, each
   with its line count and digest, checked on the bytes actually read (the declared size is not compared);
2. the schemas: every definition and table is valid; the built-ins of the package equal the project's and the engine's
   (else `upgrade_required`);
3. every row: valid JSON, a lowercase `uid` used once, data valid against its schema;
4. the whole: every link, table and field reference points at something in the package (`dangling_ref`).

A refusal names the part and the line. **A broken package imports nothing.** A good one appears all at once as
uncommitted Draft changes of the copy: look at the diff, then commit. Rows keep their ids and both dates. A waited call
returns the builds of the declared indexes in `pending`. While the import runs, every write to the branch is
`job_pending`; reads are served.

## Apply

`apply(branch, dir, digest)` delivers a package to a live project: a release from dev to prod, or a load of rows. It
runs the same checks as a job, like import. The result is again uncommitted Draft changes: review, then commit, or
revert and nothing happened.

**Example.** `prod` was once imported from `dev`. Since then editors added the product `gift-card` in prod. Dev renamed
the field `title` to `name`, added the table `brands`, changed the price of `iphone-15`, and renamed the row `phones` to
`smartphones`.

| After `apply` of dev's package, in prod's Draft | Why |
|---|---|
| `products.title` is now `name` in every row, `gift-card` included, values kept | the field is matched by its identity, not its name |
| table `brands` exists with its rows | new in the package |
| `iphone-15` has the new price; its `updatedAt` is now | changed |
| `phones` is now `smartphones`, and every product still points at it | the row is matched by its identity |
| the 11 other categories are not touched | identical rows leave no trace (in `products` every row is rewritten, because its schema changed) |
| `gift-card` is still there | rows and tables only the target has are kept |

The result gives the same in numbers. Per catalog entry: `change` (`none`, `changed`, `added`, `removed`), how it was
matched (`by: 'uid' | 'name'`), `renamedFrom` and the schema steps (`ops`). Per table: `lines`, `added`, `adopted`,
`changed`, `removed`, counted as `diff(head, draft)` shows them.

### Rules

- **Schema.** For every table in the package, the package's schema wins. The engine derives the migration (rename, add,
  remove, change of type) and runs it on the target's rows. A field only the target has in such a table is removed
  with its values. A table only the target has is kept.
- **Rows.** A row of the package replaces the matching row of the target. No match makes a new row. An identical row is
  skipped. Rows only the target has are kept.
- **Matching.** First by identity: this works when the target got its content from the same source, and it follows
  renames. Otherwise by name: a table by name, a field by its place in the schema, a row by id. That covers two projects
  created independently. A name match cannot follow a rename: it shows as a new row, and the old one stays. A package
  row matched by id to a row the target made itself keeps the target's identity and `createdAt` (`adopted`).
- **The package wins.** If the target changed a row and the package has another version, the package's version lands in
  the Draft. Nothing is lost silently: `compare` with Head shows every field that changes, with before and after. A row
  or field can be reverted on its own before the commit when its table's schema did not change in this apply; a table
  whose schema changed is kept or reverted together with that change. A reverted row comes again with the next apply.
  For a three-way merge, apply into a fork and merge the fork.
- **The target's Draft must have no change at all**: an edit and its undo count, so revert first (`invalid_state`).
  While the apply runs, every write to the branch is `job_pending`; reads are served. So the review shows exactly what
  the package did.
- **Dates.** A new row keeps its `createdAt` from the package; a matched row keeps its own. `updatedAt` of every row the
  apply creates or changes is the time of the apply. A row that is not in the package and only takes the new shape of
  its table keeps its `updatedAt`, as after any schema change.
- **Files** travel as in import.
- **All or nothing.** Any problem stops the apply, names the row, and leaves the target as it was: a row the new schema
  refuses, from the package or already in the target, or a link to nothing.

### Options

- `rowsOf: ['products']` loads the rows of the listed tables only. Schemas are always delivered. A link to a table
  outside the list must find its row in the target by id.
- `rowsOf: []` delivers schemas only.
- `mirror: true` makes the target equal to the package: rows, tables and definitions only the target has are removed
  through the usual removal rules. It takes a whole package only; with `rowsOf` it is `unsupported`. More rows to remove
  one by one than [Limits](API.md#limits) allows is `too_large`; a table only the target has is dropped as a table.
- `dry: true` runs to the end and keeps nothing. It returns the result, or the refusal a real apply would give.
- `cast: 'lenient'` works as for a schema save.

### Refusals

Nothing is applied when:
- an id of the package is held by a target row the package does not match (`exists`, naming table and id);
- a package table or definition was deleted in the target (`invalid_state`);
- a table is renamed onto a name the target holds (`exists`);
- a package row's identity lives in another table of the target (`exists`);
- a schema change swaps two field names (`unsupported`);
- any row, of the package or of the target, is refused by the new schema (named).

## Guarantees

- The same revision exported twice with the same options gives the same bytes, so the same digest.
- A package is checked whole first: a late invalid row leaves nothing, and the good package then imports whole.
- A refused import or apply leaves the target's Draft and its version as they were.
- Import and apply end as uncommitted Draft changes: nothing reaches Head without a commit.
- Apply keeps the rows and tables only the target has, unless `mirror`.
- The copy's identities are derived from the package's: the same package delivered again to the same project lands
  on the same rows.

## Limits

- One revision per package: no history, no other branches, no Draft (`unsupported`: commit first).
- An engine reads only packages of its own format version.
- Each part (a piece, the file list) is held in memory whole. A running import or apply reads its directory until it
  ends: every instance that runs a worker needs it at the same path ([OPERATIONS.md](OPERATIONS.md#the-worker)).
- A name match cannot follow a rename: the renamed row shows as new, and the old one stays.
- A schema change that swaps two field names is `unsupported`; `mirror` removes a capped number of rows one by one ([Limits](API.md#limits), `too_large`).
- An apply is not a three-way merge: the package wins. For a merge, apply into a fork and merge the fork.
- Bytes of files are never part of the engine's export.
