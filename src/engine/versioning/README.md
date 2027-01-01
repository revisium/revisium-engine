# src/engine/versioning

The versioned store: row versions, what a reader sees, branches and revisions, and the context of the call that
writes them.

- `call-context/`: the call in progress: its context, request id and stored result, the Draft's version, the facts a
  recorder takes.
- `field-sql/`: the SQL expression of a field of row data, one source for an index and the reader it serves.
- `versions/`: row versions and the one visibility rule: the table `ver`, its statements and the fragments bulk writes
  use.
- `branches/`: projects, branches, Head and Draft, lineage, revisions.

Rules: [storage.md](../../../docs/architecture/storage.md), [revisions.md](../../../docs/architecture/revisions.md),
[projects.md](../../../docs/architecture/projects.md); each file,
[code map](../../../docs/architecture/code-map.md#layout-of-the-base).
