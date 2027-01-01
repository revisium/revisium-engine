# src/engine/data

Tables and rows: the one write path, the reads, references, declared indexes and the recompute of dependent rows.

- `tables/`: tables and definitions as catalog rows; the compiled schema of a table, cached.
- `refs/`: references for every plugin that declares an edge: targets, removal policies, the repair of referrers.
- `indexes/`: declared indexes and the physical indexes on `ver`.
- `reads/`: the query surface: get, list, query, count, search, find, and the typed reads plugins get.
- `rows/`: row writes: the one write path, the rows a client writes, a patch, many rows, the bulk job kinds.
- `recompute/`: dependent rows recomputed through the write path.

Rules: [writes.md](../../../docs/architecture/writes.md), [links.md](../../../docs/architecture/links.md),
[queries.md](../../../docs/architecture/queries.md), [schemas.md](../../../docs/architecture/schemas.md); each file,
[code map](../../../docs/architecture/code-map.md#layout-of-the-base).
