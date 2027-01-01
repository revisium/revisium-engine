# src/extensions/plugins/links

The plugins `links`, `tableRefs` and `fieldRefs`: the keywords `x-link`, `x-table` and `x-field`, the kinds
`builtin:Link`, `builtin:LinkPair`, `builtin:TableRef`, `builtin:FieldRef`, and the links API.

- `index.ts`: the entry; it only re-exports.
- `plugin.ts`: each plugin: its keyword, its edge, its kinds.
- `kinds.ts`: the kinds: their arguments and the node each writes.
- `api.ts`: `LinksApi`: backlinks, backlink counts, links from a row, references.

Rules: [links.md](../../../../docs/architecture/links.md), [API.md](../../../../docs/API.md#11-links-and-references);
each file, [code map](../../../../docs/architecture/code-map-plugins.md#layout).
