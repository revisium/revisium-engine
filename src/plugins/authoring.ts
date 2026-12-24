// The authoring contract: what a plugin may use of the base (docs/architecture/plugins.md). The shipped plugins and the
// audit module import it; it is internal: the package root exports only `Plugin` and `Recorder`, as opaque types.
export { FIRST_N, EMPTY, followOps, get, map, plain, pointer, set } from '../engine/kit/data.ts';
export { fields, nodes, rewith, type Field, type Node } from '../engine/kit/tree.ts';
export { COLUMN, SYS, projected } from '../engine/kit/stored.ts';
export { LIMIT, pageOf } from '../engine/kit/page.ts';
export {
  type PluginCtx as Ctx,
  type Event,
  type Kind,
  type Moved,
  type Plugin,
  type ReadEdge,
  type Shown,
  type Table,
} from '../engine/contract/plugin.ts';
export { CATALOG } from '../engine/store/versions.ts';
export type { JobRef as Job, Own, Storage } from '../engine/contract/storage.ts';
export type { Point, Q } from '../engine/contract/store.ts';
// The audit contract (a recorder of facts: the audit module, a test's own).
export type { CallInfo, Fact, Queue, Recorder } from '../engine/contract/facts.ts';
