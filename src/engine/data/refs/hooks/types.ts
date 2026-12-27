import type { Put } from '../../../foundation/db/index.ts';
import type { Ctx, Event, ReadEdge, Table } from '../../../runtime/plugin-host/index.ts';
import type { Edges } from '../edges.ts';

export type Stored = { uid: string; id: string; data: any };

export type Of<K extends Event['kind']> = Extract<Event, { kind: K }>;

export type Write = (ctx: Ctx, parts: { name: string; rows: Put[] }[]) => Promise<unknown>;

export type Propagation = {
  readEdges(ctx: Ctx): Promise<ReadEdge[]>;
  propagate(
    ctx: Ctx,
    table: string,
    changed: { uid?: string; id: string; data: unknown }[],
    names?: boolean,
  ): Promise<void>;
};

// One instance of the hooks: its parts, and what `before` keeps for the `after` of the same event (the stored rows
// before a change of a row, also the old members of a table some field aggregates backwards; a table being deleted).
export type Hooks = {
  edges: Edges;
  write: Write;
  derived: Propagation;
  old: WeakMap<Event, Stored[]>;
  dropped: WeakMap<Event, Table>;
};
