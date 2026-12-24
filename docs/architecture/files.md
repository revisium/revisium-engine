# Files

A file field holds a file's description, not its bytes: the host stores the bytes, and the files plugin keeps track of
which files are uploaded and which projects hold them. A new file is `pending` until the host calls `upload`, and a
commit that would publish a pending file is refused. The plugin is a demo of the plugin contract: it never sees bytes.

Back to [How the engine works](../ARCHITECTURE.md). The contract it is built on: [plugins.md](plugins.md). Methods and
refusals: [API reference §13](../API.md#13-files) and [§16](../API.md#requests-and-files).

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
await shop.commit('main'); // refused: upload_pending, subjects [{ table: 'products', id: 'lamp' }]

await shop.upload('main', 'products', 'lamp', 'f-1',
  { size: 48211, mimeType: 'image/png', hash: 'sha256:ab12', fileName: 'lamp.png', width: 640, height: 480 });
// cover: { fileId: 'f-1', status: 'uploaded', url: '/files/f-1', size: 48211, ... }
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

## A file field

A file field is a use of the shipped definition `builtin:File`, `{ "$ref": "builtin:File" }`. It takes no arguments;
beside `$ref` only `title` and `description` are allowed. The stored value is an object:

| Member | Set by |
|---|---|
| `fileId` | the client; a new file without one gets a random id |
| `status` | the plugin: `pending` or `uploaded` |
| `url` | the plugin: `""` while pending, `/files/<fileId>` once uploaded |
| `size`, `mimeType`, `hash`, `fileName`, `width`, `height` | `upload`, from what the host reports |

Every member but `fileId` belongs to the plugin. A value the client sends for one of them is not kept.

## Pending and upload

- **A write.** Before validation, the plugin looks at every file of each row. A file that a stored version of the same
  row (same table and row id, on any branch) already had keeps that version's members; an uploaded version wins over a
  pending one. Any other file becomes `pending` with blank members. A file another row uploaded does not count: in a new
  row it is pending.
- **`upload(branch, table, id, fileId, info?, { expect? })`** marks the file `uploaded` in the Draft row and sets its
  url. Its members come from `info`; a member `info` lacks gets `0`, `""`, or for `hash` the text `sha1:<fileId>`. It
  is a row write through the engine's write path, so it is validated, can carry `expect`, and moves the row's
  `updatedAt`.
- **Refusals of `upload`.** `not_found` when the row holds no file with that id. `exists` when the hash or size differs
  from the description of an imported file, from what any project, this one included, holds under that `fileId`, or
  when the key is freed and the host has not forgotten it yet.
- **No replaced bytes.** Old revisions name a file by its id, so an uploaded file's bytes never change. An upload of a
  held key again, in the same row or another, goes through only with the same hash and size; other bytes are
  `exists`, as a taken file key. To replace a file, write a new file value (a new `fileId`) and upload that.
- **Commit.** A commit, full or partial, is refused with `upload_pending` while a version it would publish holds a
  pending file. `subjects` names the rows (the first ones, [Limits](../API.md#limits)). The rest of the Draft does not matter: a partial commit of an
  uploaded row goes through while another row is pending.

## Holds

A hold says that a project holds a file key. `upload` records the hold, with what the host reported, in the plugin's
own table `files_held`. Holds are per project and per key:

- A hold lives until the project is purged. Removing the row, deleting the table, squashing the revisions that showed
  the file, or deleting and purging a branch does not end it. A soft-deleted project keeps its holds.
- The hold is the file's receipt. A write of a row that has a stored version, naming a file no stored version of that
  row shows, takes the file's status and members from the project's hold, not `pending`. This covers a file whose
  versions a squash removed; it also holds for a key the row never had, once the project holds it.
- Every hold of one key, in this project or another, has the same hash and size.
- An import or apply stages its holds with its job. The switch makes them the project's; a failed, cancelled or dry job
  releases them.

## Freed keys

When the last hold of a key goes (a project purge, or the cleanup of an import job), the key is written to
`files_freed`. The host's cleanup:

1. `freed()` on the root lists the freed keys.
2. The host deletes the bytes.
3. `forgetFreed(keys)` removes the keys from the list.

Until step 3, a new hold of such a key is refused: an upload of it is `exists`, because its bytes may be half
deleted. An import does not share a freed key: the file arrives pending. `freed`, `forgetFreed` and the root's `usage` exist on the root handle only, and only on an engine created
with the files plugin.

## Usage

- `usage()` on a project handle: `{ files, bytes }`, the keys the project holds, each once, with the size its upload
  reported. A pending file counts nothing.
- `usage(projects?)` on the root: one `{ project, files, bytes }` per project by name; every project when none are
  named.

## Packages

Export lists each file a row holds in `files.ndjson`: its id, checksum, size, type, url and the row and path that hold
it. On import, a file is shared when this installation already holds that `fileId` with the same hash and size: it
stays `uploaded`, and the new project holds it too. Any other file arrives `pending`, with its description kept and
`url: ""`; the host fetches the bytes and calls `upload`, which must report the described hash and size. Details:
[EXPORT.md](../EXPORT.md#how-files-travel).

## File versions

`builtin:File` is a built-in document with a version. The data it stores changed shape twice:

| Version | Members | Plugin |
|---|---|---|
| 1 | `fileId`, `status`, `url` | `filesPlugin(1)` |
| 2 | + `size`, `mimeType`, `hash` | `filesPlugin(2)` |
| 3 | + `fileName`, `width`, `height` (`0` for a file that is not an image) | `files`, which is `filesPlugin(3)` |

- A new project is seeded with the version of the plugin the engine runs. The member nodes carry fixed `x-id`s, so an
  upgrade derives its schema steps from them.
- An engine with a newer plugin refuses a row write into a table that uses an older `File` with `upgrade_required`, a
  merge's rows included, until `upgrade(branch)`. That migration keeps each file's members and adds the new ones blank.
  Version 1 goes to 3 in one upgrade.
- `filesPlugin(1)` and `filesPlugin(2)` exist to run a database written by an older release.

## Guarantees

- A file is pending until uploaded: no write the client sends makes it `uploaded`.
- A commit, whole or selected, waits for the files it shows: no committed revision holds a pending file.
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
- The plugin keeps no list of files per row: finding a file's earlier members reads the row's stored versions.
