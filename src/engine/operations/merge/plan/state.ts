import { isDeepStrictEqual as same } from 'node:util';
import type { LogEntry, LogOp, Path, Resolution, Select } from '../../../foundation/types/index.ts';
import type { Point, Q, Stored } from '../../../foundation/db/index.ts';
import type { Refs } from '../../../foundation/schema-model/index.ts';
import type { changedRows, rowsAt } from '../../../versioning/versions/index.ts';
import type { Item } from '../../partial/index.ts';

export type V = { id: string; data: any } | null;

export type Changed = Awaited<ReturnType<typeof changedRows>>[number];

// A row the merge writes; `table`: its table's name.
export type Write = { tbl: string; uid: string; table: string; ours: V; to: V };

export type Sides = { ours: Point; theirs: Point };

// What the executor knows of the schemas: `derived(tbl, source)`, the field paths plugins compute in the target's
// schema or the source's; `unit(tbl, path)`, a field merged as one value; `kept(tbl, m)`, the target's schema holds the
// node of marker `m` with the keyword value its frozen use stands for; `refsFrom`, the definitions of a catalog.
export type Rules = {
  derived: (tbl: string, source: boolean) => Path[];
  unit: (tbl: string, path: Path) => boolean;
  kept: (tbl: string, m: LogOp) => boolean;
  refsFrom: (cat: Stored[]) => Refs;
};

// Steps per table whose catalog row is at the source's state: after the target's log (o) and the base's (b).
export type Steps = { o: LogEntry[] | null; b: LogEntry[] | null };

// A plan under way: what it read and still uses (the target's Draft `ours` and its catalog), and what it found so far.
export type Planning = {
  q: Q;
  ours: Point;
  catalog: Stored[];
  allowLoss: boolean;
  rules: Rules;
  names: Map<string, string>;
  changes: Changed[];
  now: Awaited<ReturnType<typeof rowsAt>>;
  select: Item[] | undefined;
  resolve: (Item & Omit<Resolution, keyof Select>)[];
  history: Map<string, V[]>;
  mine: Changed[];
  conflicts: Select[];
  writes: Write[];
  failed: Select[];
  lost: Select[];
  skipped: [string, LogEntry[] | null][];
  steps: Map<string, Steps>;
  replayed: Map<string, any>;
  placedOn: Set<string>;
};

export const row = (id: string | null | undefined, data: any): V => (id ? { id, data } : null);

type Now = Pick<Planning, 'now'>;

// The target's row as its Draft holds it.
export const ourRow = (pl: Now, c: Changed): V => row(pl.now.get(c.uid)?.id, pl.now.get(c.uid)?.data);

// The target changed the row since the base.
export const targetChanged = (pl: Now, c: Changed) => !same(ourRow(pl, c), row(c.from_id, c.from_data));
