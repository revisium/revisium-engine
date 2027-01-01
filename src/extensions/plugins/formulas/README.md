# src/extensions/plugins/formulas

The plugin `formulas`: the keyword `x-formula` and the kind `builtin:Formula` over `@revisium/formula`. Computed
fields are stored; dependent rows, also across links, are recomputed after a write.

- `plugin.ts`: the plugin and its hooks: prepare, reads, after, checkPartial.
- `model/`: what every stage shares: the kind, places and paths, the tables at a point, parsed expressions, refusals.
- `compile/`: a schema's formulas as the library's row document; cycles and read edges across tables.
- `rows/`: computing rows: fetching what they read, evaluating, the order of values.
- `saves/`: a schema save: moved fields followed, renamed tables, the checks after the save.
- `partial/`: a partial commit or revert: rows whose stored values no longer match.

Rules: [formulas.md](../../../../docs/architecture/formulas.md), [API.md](../../../../docs/API.md#12-formulas); each
file, [code map](../../../../docs/architecture/code-map-plugins.md#layout).
