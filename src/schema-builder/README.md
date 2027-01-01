# src/schema-builder

The schema builder `s`: scripts write a table's schema by chaining, and the result is the plain JSON Schema document
the engine stores. The engine never imports it, and it has no runtime dependencies.

- `index.ts`: the entry; it only re-exports.
- `builder.ts`: `s`: the fields, the kinds' uses, definitions, tables, `edit`.
- `use.ts`, `field.ts`, `definition.ts`, `table.ts`: the classes the chainers return.
- `editor.ts`: `s.edit`: move, add, remove and change in a stored document, keeping `x-id`s.
- `shape.ts`, `types.ts`: object shapes, their indexed paths, the row types of `s.Infer`.

Rules: [Schema builder](../../docs/architecture/code-map-plugins.md#schema-builder); schemas,
[schemas.md](../../docs/architecture/schemas.md), [GUIDE-schemas.md](../../docs/GUIDE-schemas.md).
