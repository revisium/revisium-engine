# src/extensions/plugins

The plugins the package ships. Each owns a schema keyword and its built-in kinds, and the base calls its hooks around
every row write.

- `links/`: `x-link`, `x-table`, `x-field`: links and table and field references, stored as row identities.
- `formulas/`: `x-formula`: computed fields over `@revisium/formula`, also across rows.
- `files/`: `x-file`: file values, uploads, holds and usage.
- `system/`: `x-sys`: system fields shown on read, never stored.

Rules: the contract, [plugins.md](../../../docs/architecture/plugins.md#the-shipped-plugins); each file,
[code map](../../../docs/architecture/code-map-plugins.md#layout).
