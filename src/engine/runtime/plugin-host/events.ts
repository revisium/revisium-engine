import type { Op } from '../../foundation/types/index.ts';
import type { Put } from '../../foundation/db/index.ts';
import type { Node } from '../../foundation/schema-model/index.ts';

type Before = { uid: string; id: string; data: unknown }[];

export type RowsEvent = {
  kind: 'rows';
  table: string;
  schema: object;
  nodes: Node[];
  rows: Put[];
  by?: string;
  restore?: boolean;
  partial?: boolean;
  before?: Before;
};

export type RowEvent = { kind: 'row'; table: string; id: string; to: string | null; before?: Before };

export type TableEvent = { kind: 'table'; table: string; to: string | null };

// ops: absent on create
export type SchemaEvent = { kind: 'schema'; table: string; schema: object; nodes: Node[]; ops?: Op[]; was?: Node[] };

export type Event = RowsEvent | RowEvent | TableEvent | SchemaEvent;

// A table (tbl = CATALOG, id and was its names) or a row whose state at ctx.p differs from before a partial commit or
// revert; null: absent. data: the row at Head and in the Draft before the change, so what it linked before is seen.
export type Moved = {
  table: string;
  tbl: string;
  uid: string;
  id: string | null;
  was: string | null;
  data?: unknown[];
};
