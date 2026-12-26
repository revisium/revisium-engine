// The package entry (`@revisium/engine`), its only public one: the folders below are internal and not exported as
// subpaths. Importing it runs no setup: plugins and the audit module are plain objects and functions until `create` (and
// `init`) gets them. The audit module's `Revision` is `AuditRevision`; the builder's types are `Schema*`.
export { default, default as create } from './engine/api/create.ts';
export * from './engine/foundation/types/types.ts';

// The shipped plugins and the public methods they add to a handle. `Plugin` is opaque: its members are not part of the
// public contract in 1.0 (no plugins of one's own); a plugin is passed to `create` as it is.
export { links, tableRefs, fieldRefs, type LinksApi } from './plugins/links/links.ts';
export { formulas } from './plugins/formulas/formulas.ts';
export { files, filesPlugin, type FilesAdmin, type FilesApi } from './plugins/files/files.ts';
export { system } from './plugins/system/system.ts';
export type { Plugin } from './plugins/authoring.ts';

// The schema builder: `s` writes the JSON Schema document a table or a definition takes; the types are what its methods
// return and take.
export {
  s,
  type Def as SchemaDef,
  type Editor as SchemaEditor,
  type Field as SchemaField,
  type Table as SchemaTable,
  type Use as SchemaUse,
} from './schema/index.ts';

// The audit module, `create(url, plugins, { audit: audit({ level }) })`. `Recorder` (what the `audit` option takes) is
// opaque: its members are not part of the public contract in 1.0.
export type { Recorder } from './plugins/authoring.ts';
export {
  audit,
  type AuditAdmin,
  type AuditApi,
  type AuditEvent,
  type Blame,
  type By,
  type Digest,
  type DigestFilter,
  type Editors,
  type HistoryItem,
  type Keep,
  type Level,
  type LogFilter,
  type Revision as AuditRevision,
  type Writer,
} from './audit/audit.ts';
