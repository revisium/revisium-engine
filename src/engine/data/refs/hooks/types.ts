import type { Backlink } from '../../../foundation/types/index.ts';
import type { Put } from '../../../foundation/db/index.ts';
import type { Ctx, Event, ReadEdge, Table } from '../../../runtime/plugin-host/index.ts';
import type { Edges } from '../edges.ts';

export type Stored = { uid: string; id: string; data: any };

export type Of<K extends Event['kind']> = Extract<Event, { kind: K }>;

// Returns the uids storage wrote.
export type Write = (ctx: Ctx, parts: { name: string; rows: Put[] }[]) => Promise<string[]>;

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
  removals: WeakMap<Ctx, Removals>;
};

// A removed row, table or field: `uids`, the identities its referrers hold.
export type Removal = { table: string; id: string; uids: string[]; of: 'row' | 'table' | 'field' };

// The removals of one write: those staged and not yet checked, then (`checked`) the referrers of each uid and the distinct
// rows holding them, so the cap and restrict hold across the whole write.
export type Removals = {
  staged: Removal[];
  referrers: Map<string, Backlink[]>;
  holders: Set<string>;
  checked: boolean;
};
