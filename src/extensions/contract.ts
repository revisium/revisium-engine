// The authoring contract: what a plugin may use of the base (docs/architecture/plugins.md). The shipped plugins and the
// audit module import it; it is internal: the package root exports only `Plugin` and `Recorder`, as opaque types.
export { EMPTY, followOps, get, map, plain, pointer, set } from '../engine/foundation/row-data/index.ts';
export { EngineError, FIRST_N, LIMIT, pageOf } from '../engine/foundation/types/index.ts';
export type { Expect, Path, Select, Written } from '../engine/foundation/types/index.ts';
export {
  fields,
  nodes,
  rewith,
  type Field,
  type Node,
  COLUMN,
  SYS,
  projected,
} from '../engine/foundation/schema-model/index.ts';
export type {
  PluginCtx as Ctx,
  Event,
  RowsEvent,
  RowEvent,
  TableEvent,
  SchemaEvent,
  Kind,
  Moved,
  Plugin,
  PluginBase,
  Asset,
  ReadEdge,
  Shown,
  Table,
  Recorder,
  JobRef as Job,
  Own,
  Storage,
  Outside,
  Found,
} from '../engine/runtime/plugin-host/index.ts';
export { methodsOf } from '../engine/runtime/plugin-host/index.ts';
export { CATALOG } from '../engine/versioning/versions/index.ts';
export type { Point, Put, Q } from '../engine/foundation/db/index.ts';
// The audit contract (a recorder of facts: the audit module, a test's own).
export type { CallInfo, Fact, Queue } from '../engine/versioning/call-context/index.ts';
