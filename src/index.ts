// The package entry (`@revisium/engine`), its only public one: the folders below are internal and not exported as
// subpaths. Importing it runs no setup: plugins and the audit module are plain objects and functions until `create` (and
// `init`) gets them. The audit module's `Revision` is `AuditRevision`; the builder's types are `Schema*`.
export { create, create as default } from './engine/api/index.ts';
export { EngineError } from './engine/foundation/types/index.ts';
export type {
  Actor,
  Admin,
  AdminBase,
  ApplyOptions,
  ApplyResult,
  At,
  Backlink,
  BacklinkCount,
  Batch,
  BranchInfo,
  Built,
  Call,
  Cast,
  Change,
  ChangeSetInfo,
  CloseOptions,
  CommitOptions,
  CompareOptions,
  DefinitionArgs,
  DiffCounts,
  DiffSummary,
  DraftInfo,
  DraftWritten,
  Dry,
  Engine,
  EngineBase,
  ErrorCode,
  Expect,
  FieldChange,
  FindOptions,
  Found,
  HistoryEntry,
  HistoryOptions,
  Hit,
  Hook,
  HostOption,
  IndexInfo,
  JobInfo,
  JobsOptions,
  LinkFrom,
  LogEntry,
  LogOp,
  Many,
  MergeOptions,
  MigrateResult,
  Named,
  NewProject,
  Op,
  Operation,
  Origin,
  Page,
  Paging,
  Path,
  Pending,
  Project,
  ProjectBase,
  ProjectInfo,
  PutExpect,
  Query,
  ReadRow,
  Repeat,
  Resolution,
  Retained,
  Retention,
  Revision,
  RevisionInfo,
  Row,
  RowChange,
  RowSet,
  RowTimes,
  SaveOptions,
  SchemaInfo,
  SchemaPatch,
  SchemaSave,
  SearchOptions,
  Seed,
  Select,
  SquashOptions,
  SquashResult,
  Wait,
  Written,
  WrittenRows,
} from './engine/foundation/types/index.ts';

// The shipped plugins and the public methods they add to a handle. `Plugin` is opaque: its members are not part of the
// public contract in 1.0 (no plugins of one's own); a plugin is passed to `create` as it is.
export { links, tableRefs, fieldRefs, type LinksApi } from './extensions/plugins/links/index.ts';
export { formulas } from './extensions/plugins/formulas/formulas.ts';
export { files, filesPlugin, type FilesAdmin, type FilesApi } from './extensions/plugins/files/index.ts';
export { system } from './extensions/plugins/system/index.ts';
export type { Plugin } from './extensions/plugins/authoring.ts';

// The schema builder: `s` writes the JSON Schema document a table or a definition takes; the types are what its methods
// return and take.
export {
  s,
  type Def as SchemaDef,
  type Editor as SchemaEditor,
  type Field as SchemaField,
  type Table as SchemaTable,
  type Use as SchemaUse,
} from './schema-builder/index.ts';

// The audit module, `create(url, plugins, { audit: audit({ level }) })`. `Recorder` (what the `audit` option takes) is
// opaque: its members are not part of the public contract in 1.0.
export type { Recorder } from './extensions/plugins/authoring.ts';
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
} from './extensions/audit/index.ts';
