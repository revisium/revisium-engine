# src/extensions

What sits around the base: the shipped plugins and the optional audit module. Both reach the base only through the
contract.

- `contract.ts`: the contract the shipped plugins and the audit module import: re-exports of the base.
- `plugins/`: the shipped plugins: links, formulas, files, system fields.
- `audit/`: the audit module: a recorder of the facts the base notes during each call.

Rules: the plugin contract, [plugins.md](../../docs/architecture/plugins.md); tables a plugin or module owns,
[owned-storage.md](../../docs/architecture/owned-storage.md); each file,
[code map](../../docs/architecture/code-map-plugins.md#layout).
