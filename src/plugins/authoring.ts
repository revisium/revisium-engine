// The authoring contract: what a plugin may use of the base (docs/architecture/plugins.md). The shipped plugins and the
// audit module import it; it is internal: the package root exports only `Plugin` and `Recorder`, as opaque types.
export { FIRST_N, EMPTY, followOps, get, map, plain, pointer, set } from '../engine/foundation/kit/data.ts';
export { LIMIT, pageOf } from '../engine/foundation/kit/page.ts';
export { fields, nodes, rewith, type Field, type Node } from '../engine/foundation/schema-model/tree.ts';
export { COLUMN, SYS, projected } from '../engine/foundation/schema-model/stored.ts';
export type {
  PluginCtx as Ctx,
  Event,
  Kind,
  Moved,
  Plugin,
  ReadEdge,
  Shown,
  Table,
  Recorder,
} from '../engine/runtime/plugin-host/plugin.ts';
export type { JobRef as Job, Own, Storage } from '../engine/runtime/plugin-host/storage.ts';
export { CATALOG } from '../engine/versioning/versions/store/versions.ts';
export type { Point, Q } from '../engine/foundation/db/index.ts';
// The audit contract (a recorder of facts: the audit module, a test's own).
export type { CallInfo, Fact, Queue } from '../engine/versioning/calls/index.ts';
