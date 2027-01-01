# src/extensions/plugins/files

The plugin `files`: the keyword `x-file` and the built-in document `builtin:File`. A file field holds a file's
description, not its bytes: the host stores the bytes, and the plugin keeps track of which files are uploaded, which
projects hold which file keys, and which keys no project holds any more. It never sees bytes: it is a demo of the plugin
contract ([plugins.md](../../../../docs/architecture/plugins.md),
[owned-storage.md](../../../../docs/architecture/owned-storage.md)).

This page is the plugin's specification. Method signatures: [API reference §13](../../../../docs/API.md#13-files) and
[§16](../../../../docs/API.md#requests-and-files).

## Example: a file from put to purge

```ts
import { create, files } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!, [files]);
await engine.init();
await engine.createProject('shop');
const shop = await engine.project('shop');
const draft = { branch: 'main', at: 'draft' } as const;

await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['title', 'cover'],
  properties: { title: { type: 'string' }, cover: { $ref: 'builtin:File' } },
});
await shop.put('main', 'products', 'lamp', { title: 'Lamp', cover: { fileId: 'f-1' } });
await shop.get(draft, 'products', 'lamp');
// cover: { fileId: 'f-1', status: 'pending', url: '', size: 0, mimeType: '', hash: '', fileName: '', width: 0, height: 0 }
await shop.commit('main'); // Head shows the cover pending

await shop.upload('main', 'products', 'lamp', 'f-1',
  { size: 48211, mimeType: 'image/png', hash: 'sha256:ab12', fileName: 'lamp.png', width: 640, height: 480 });
// cover: { fileId: 'f-1', status: 'uploaded', url: '/files/f-1', size: 48211, ... }; the project holds f-1
await shop.commit('main');

await shop.put('main', 'products', 'lamp', { title: 'Desk lamp', cover: { fileId: 'f-1' } }); // still 'uploaded'
await shop.usage(); // { files: 1, bytes: 48211 }

await shop.remove('main', 'products', 'lamp');
await shop.commit('main');
await shop.usage(); // { files: 1, bytes: 48211 }: the project still holds f-1
await engine.deleteProject('shop');
await engine.purgeProject('shop');
await engine.freed(); // ['f-1']: no project holds it; the host deletes the bytes, then
await engine.forgetFreed(['f-1']);
```

## Rules

**A file value.** A file field is `{ "$ref": "builtin:File" }`; beside `$ref` only `title` and `description` are
allowed. The stored value is `{ fileId, status, url, size, mimeType, hash, fileName, width, height }`:

| Member | Set by |
|---|---|
| `fileId` | the client; a new file without one gets a random id |
| `status` | the plugin: `pending` or `uploaded` |
| `url` | the plugin: `""` while pending, `/files/<fileId>` once uploaded |
| `size`, `mimeType`, `hash`, `fileName`, `width`, `height` | `upload`, from what the host reports; `width` and `height` are `0` for a file that is not an image |

- Every member but `fileId` belongs to the plugin. Nothing else the client sends is kept.

**A write** (any row write, a merge's and a migration's rows included), before validation:
- A file that a stored version of the same row (same table and row id, on any branch) had is that version's value. An
  uploaded version wins over a pending one.
- A file of a row with a stored version that no stored version shows takes its value from the project's hold of that
  key, when there is one: the value is uploaded, with the hold's receipt. This keeps a file whose versions a squash
  removed.
- Any other file is pending with blank members (`0`, `""`). A file another row uploaded does not count: in a new row it
  is pending.

**Upload**, `upload(branch, table, id, fileId, info?, { expect? })`:
- It marks each file of the Draft row with that `fileId` uploaded, sets its url and takes its members from what
  `info` reports over that place's description (an imported file's), and for a member neither has `0`, `""`, or for
  `hash` the text `sha1:<fileId>`. A file whose `mimeType` is not `image/…` has `width` and `height` `0`. The hold
  keeps the last place's members: its receipt.
- It is a row write through the engine's write path: it is validated, moves the row's `updatedAt`, and with `expect`
  is exclusive and `conflict` when the row is gone or its version differs.
- `not_found` when the table or the row is missing or the row holds no file with that `fileId`.
- `exists` when the receipt's hash or size differs from the file's description, or from any hold of that key, in any
  project, or when the key is freed and the host has not forgotten it yet.
- Then the project holds the key with the receipt; an upload of a key the project holds again, with the same hash
  and size, updates the hold's receipt.
- No replaced bytes: old revisions name a file by its key, so a held key's hash and size never change. To replace a
  file, write a new file value (a new `fileId`) and upload that.

**Commit.** A pending file is a normal state: a commit, full or partial, publishes it pending. A later upload and
commit publish it uploaded. A partial commit or revert takes each field's file from its side as it is: committing
another field of the row publishes the file as Head holds it, whatever the Draft uploaded since.

**Holds and receipts.** A hold says that a project holds a file key; it keeps the receipt, what the host reported at
the upload.
- A hold lives until the project is purged. Removing the row, deleting the table, a squash, deleting or purging a
  branch, or a soft delete of the project does not end it.
- Every hold of one key, in this project or another, has the same hash and size.
- An import or apply stages its holds under its job: the switch makes them the project's; a failed, cancelled or dry
  job releases them.

**Freed keys.** When the last hold of a key goes (a project purge, or the release of a job's staged holds), the key is
freed. The host's cleanup: `freed()` on the root lists the freed keys; the host deletes their bytes;
`forgetFreed(keys)` removes them from the list. Until then an upload of such a key is `exists`, because its bytes may
be half deleted, and an import does not share it.

**Usage.** `usage()` on a project handle: `{ files, bytes }`, the keys the project holds, each once, with the size of
its receipt; a pending file counts nothing. `usage(projects?)` on the root: one `{ project, files, bytes }` per
project by name, every project when none are named, soft-deleted ones included. `freed`, `forgetFreed` and the root's
`usage` exist on the root handle only, and only on an engine created with the files plugin.

**Packages** ([EXPORT.md](../../../../docs/EXPORT.md#how-files-travel)).
- An export lists each file a row holds in `files.ndjson`: its id, checksum, size, type, url, and the row and path
  that hold it.
- On import, a file is shared when this installation holds its key with the same hash and size: it is uploaded, with
  its url and the package's members, and the new project holds the key too (staged, as above). A file the package has
  pending with a description is shared alike. Any other file arrives pending with its description kept
  and `url: ""`; the host fetches the bytes and calls `upload`, which must report the described hash and size.

**The File document.** `builtin:File` is a built-in document with one version. A new project is seeded with it. Its
member nodes carry fixed `x-id`s, so a later version can derive its upgrade from them
([schemas](../../../../docs/architecture/schemas.md#definitions-and-built-ins)).

## Data

| What | Where | Changed by |
|---|---|---|
| a file value | inside the row's data, in the engine's row versions | a row write (the rules above), `upload` |
| a hold and its receipt | `files_held (key, project, job, info)`: `info` is the receipt; `job` set for a staged hold | `upload`, an import or apply, a job's switch and cleanup, a project purge |
| a freed key | `files_freed (key)` | the last hold of a key released; the host's `forgetFreed` |
| the File document | the built-in `builtin:File` in each project's catalog | seeded with a new project |

A hold or release takes one advisory lock per key, in key order, so two holders of one key never wait on each other in
a cycle. The DDL: `store/schema.sql`.

## Guarantees

- A file is pending until uploaded: no write the client sends makes it `uploaded`.
- A file a row already had keeps its value: the members the client sends are not kept.
- Receipts are kept: a project's uploaded file keeps its status and members after a squash removed every version that
  showed it.
- Branch delete, restore and purge keep a project's holds; a project purge ends them.
- A key is listed by `freed()` only when no project holds it, and it takes no new hold until the host forgets it.
- A held key keeps its hash and size: no upload, in any project, changes them.

## Limits

- A demo: the engine never sees bytes. A checksum is what the host reported at upload, and the url is a fixed pattern,
  not a signed link.
- Holds are never released while the project lives, so usage counts every file the project ever uploaded.
- A file another row uploaded is pending in a new row, even in the same project.
- The plugin keeps no list of files per row: finding a file's earlier value reads the row's stored versions.

## The module

The top files wire the contract to the folders below: `file/` (what a file is, with neither the contract nor SQL),
`rows/` (the files in a row's data), `upload/`, `packages/` (export and import) and `store/` (SQL only). The
dependencies point down to `file/`.

```
index.ts               the entry: `files`, the types FilesApi and FilesAdmin
files-plugin.ts        the plugin `files`: its document, prepare (kept or restored files), assets, api, storage
files-storage.ts       FilesStorage, the owned storage `files`: its DDL, a job's switch and cleanup, a project's purge
project-files.ts       ProjectFiles, FilesApi on each handle: upload, usage
root-files.ts          RootFiles, FilesAdmin on the root: freed, forgetFreed, usage
file/                  what a file is
  file-document.ts     the keyword, builtin:File, its members and their blanks
  file-value.ts        FileValue: a pending, uploaded or described file value
  receipt.ts           Receipt: what the host reported, with the blanks; the same bytes
rows/                  the files in a row's data
  file-fields.ts       FileFields: the files at every x-file path of a row, found and replaced
  earlier-files.ts     EarlierFiles: the files a row's stored versions had, uploaded wins; the ones they lack
  kept-files.ts        the rule of a write: each file kept from before, from the project's hold, or pending
  table-named.ts       a table by name, not_found
upload/                one upload
  file-upload.ts       FileUpload: the named file, conflict, the taken key, the hold, the row write
  taken-key.ts         refuseTakenKey: the one owner of `exists`
packages/              export and import
  file-assets.ts       the files of a row as export assets (files.ndjson)
  restore-files.ts     an import's files: shared and held under the job, or pending with their description
store/                 SQL only
  files-store.ts       FilesStore, what own(storage) gives: the held and the freed keys
  held-keys.ts         HeldKeys: holds by project, staged by a job, locked in key order; release to freed; usage
  freed-keys.ts        FreedKeys: list, has, forget
  schema.sql           files_held and files_freed
__tests__/             unit tests of file/, rows/, upload/, packages/ and of files-storage.ts
```
