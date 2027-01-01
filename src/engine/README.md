# src/engine

The base: versioned, schema-checked rows in PostgreSQL. It has one folder per group, lowest first; a group holds one
folder per module, and a module imports only lower groups and the modules `.dependency-cruiser.cjs` lists for it.

- `foundation/`: what knows nothing about versions: row data, the public types, the schema model, database access.
- `versioning/`: the versioned store: the call in progress, row versions, branches and revisions.
- `runtime/`: what runs work: jobs, generations, the plugin host, the Draft states.
- `data/`: tables and rows: writes, reads, references, indexes, recompute.
- `operations/`: operations over a whole Draft or branch: migrations, changes, packages, partial, merge, retention,
  commit and revert.
- `api/`: the composition: builds the parts, registers the job kinds, gives the handles. Nothing below imports it.

Rules: the layers and the module gate, [ARCHITECTURE.md](../../docs/ARCHITECTURE.md#layers); every folder and file,
[code map](../../docs/architecture/code-map.md#layout-of-the-base); how the parts work together,
[how the base works](../../docs/architecture/code-map-rules.md#the-base).
