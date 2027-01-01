# src/engine/foundation

The lowest group: what knows nothing about versions. Every other group may import it.

- `row-data/`: pure functions over row data: fields by path, path helpers, the one JSON Patch applier.
- `types/`: the public types and the one `EngineError`; the vocabulary every module shares.
- `schema-model/`: the schema node tree and the one resolver of `$ref`, kinds and `x-with`; pure.
- `db/`: PostgreSQL access: the pool, transactions, savepoints, advisory locks, safe SQL pieces, the schema and its
  format stamps.

Rules: each file, [code map](../../../docs/architecture/code-map.md#layout-of-the-base); the storage,
[storage.md](../../../docs/architecture/storage.md); schemas and refs,
[schemas.md](../../../docs/architecture/schemas.md).
