import type { Plugin, ReadEdge } from '../../runtime/plugin-host/index.ts';
import type { Tables, WritePath } from '../rows/index.ts';

// A changed row of the source table, its old or new data.
export type Changed = { uid?: string; id: string; data: any };

// The rows changed in table `table`.
export type Source = { table: string; changed: Changed[] };

// With `cap`, a table with `cap` dependants or more (or a hop that reached `cap`) is null: many. `edges`: the read edges
// to follow, else every plugin's.
export type Probe = { cap?: number; edges?: ReadEdge[] };

// Rows of table `name` (uids; null: too many to find) whose derived values must follow a change, and the tables a
// recompute job of them leaves stale while it is pending.
export type Due = { name: string; uids: string[] | null; stale: string[] };

// What a derivation stands on: the plugins' read edges, the write path's `write`, the tables at a point.
export type Deriving = { plugins: Plugin[]; write: WritePath['write']; lookup: Tables };
