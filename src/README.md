# src

The source of the package `@revisium/engine`: the base, the parts around it and the schema builder. Nothing outside
this folder imports a file here but the package entries.

- `index.ts`: the package's one entry point; it only re-exports.
- `engine/`: the base: `create(databaseUrl, plugins)` returns an Engine.
- `extensions/`: the shipped plugins and the audit module, built on the plugin contract.
- `schema-builder/`: `s`, which writes the JSON Schema document of a table by chaining.

Rules: how the engine works, [ARCHITECTURE.md](../docs/ARCHITECTURE.md); what the package exports,
[Package](../docs/architecture/code-map-plugins.md#package);
every file, the [code map](../docs/architecture/code-map.md).
