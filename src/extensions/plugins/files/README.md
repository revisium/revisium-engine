# src/extensions/plugins/files

The plugin `files`: the keyword `x-file` and the kind `builtin:File`. A file value stays pending until its upload;
the plugin owns tables of its own for the holds on file keys and the keys no project holds.

- `files-plugin.ts`: `FilesPlugin`, `filesPlugin(version)` and `files`: the hooks, the assets of an export, the api,
  the storage.
- `file-version.ts`, `file-documents.ts`: one version of `builtin:File`, and the documents of versions 1 to 3.
- `file-value.ts`, `known-files.ts`: one file in a row, and the files a row's stored versions or holds already know.
- `file-upload.ts`, `pending-uploads.ts`: one upload, and the commit refusal `upload_pending`.
- `row-files.ts`, `table-named.ts`: the file values of a row, a table by name.
- `files-api.ts`, `files-admin.ts`: `FilesApi` on each handle, `FilesAdmin` on the root.
- `files-storage.ts`, `file-holds.ts`: the owned storage `files`, and the store a hook opens.
- `store/`: the SQL of its own tables and their DDL, `schema.sql`.

Rules: [files.md](../../../../docs/architecture/files.md),
[owned-storage.md](../../../../docs/architecture/owned-storage.md), [API.md](../../../../docs/API.md#13-files); each
file, [code map](../../../../docs/architecture/code-map-plugins.md#layout).
