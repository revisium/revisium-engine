# src/extensions/plugins/system

The plugin `system`: the keyword `x-sys` and the kinds `builtin:createdAt`, `updatedAt`, `id` and `version`. System
fields are shown on read from the row version's facts and never stored.

- `plugin.ts`: the plugin: strips the fields in prepare, checks a saved schema in after, shows them on read.
- `builtins.ts`: the built-in kinds and the documents it ships.
- `fields.ts`: the system fields of a node tree and the depth each is projected from.
- `rows.ts`: a write's data without them, a read's data with them.
- `schema-checks.ts`: a saved schema's refusals.

Rules: [API.md](../../../../docs/API.md#14-system-fields); each file,
[code map](../../../../docs/architecture/code-map-plugins.md#layout).
