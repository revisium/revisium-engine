# src/extensions/plugins/files

The plugin `files`: the keyword `x-file` and the kind `builtin:File`. A file value stays pending until its upload;
the plugin owns tables of its own for the holds on file keys and the keys no project holds.

- `plugin.ts`: `filesPlugin(version)` and `files`: the hooks, the assets of an export, the api, the storage.
- `storage.ts`: the owned storage `files` and `FilesAdmin`.
- `store/`: the SQL of its own tables and their DDL, `schema.sql`.
- `writes.ts`, `restore.ts`, `upload.ts`, `commit.ts`: a write, an import, an upload and the commit refusal
  `upload_pending`.
- `values.ts`, `file-versions.ts`, `tables.ts`: the file values of a row, the versions of `builtin:File`, a table by
  name.
- `api.ts`: `FilesApi`: `upload` and `usage` on each handle.

Rules: [files.md](../../../../docs/architecture/files.md),
[owned-storage.md](../../../../docs/architecture/owned-storage.md), [API.md](../../../../docs/API.md#13-files); each
file, [code map](../../../../docs/architecture/code-map-plugins.md#layout).
