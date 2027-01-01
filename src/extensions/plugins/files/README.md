# src/extensions/plugins/files

The plugin `files`: the keyword `x-file` and the kind `builtin:File`. A file value stays pending until its upload;
the plugin owns tables of its own for the holds on file keys and the keys no project holds.

- `files-plugin.ts`, `files-storage.ts`: the plugin `files` and its owned storage.
- `project-files.ts`, `root-files.ts`: `FilesApi` on each handle, `FilesAdmin` on the root.
- `file/`: what a file is: the `builtin:File` document, a file value, a receipt; neither the contract nor SQL.
- `rows/`: the files in a row's data: the file fields, the files a row had before, the rule of a write.
- `upload/`: one upload and the one owner of a taken key, `exists`.
- `packages/`: the files of an export and of an import.
- `store/`: the SQL of its own tables and their DDL, `schema.sql`.

Rules: [files.md](../../../../docs/architecture/files.md),
[owned-storage.md](../../../../docs/architecture/owned-storage.md), [API.md](../../../../docs/API.md#13-files); each
file, [code map](../../../../docs/architecture/code-map-plugins.md#layout).
