import type { Op } from '../../foundation/types/index.ts';
import type { Node } from '../../foundation/schema-model/index.ts';

type Before = { uid: string; id: string; data: unknown }[];

export type Event =
  | {
      kind: 'rows';
      table: string;
      schema: object;
      nodes: Node[];
      rows: { id: string; data: unknown }[];
      by?: string;
      restore?: boolean;
      before?: Before;
    }
  // checked: a removal whose referrers its caller checks and repairs itself (a removeMany job, all its rows at once).
  | { kind: 'row'; table: string; id: string; to: string | null; before?: Before; checked?: true }
  | { kind: 'table'; table: string; to: string | null }
  | { kind: 'schema'; table: string; schema: object; nodes: Node[]; ops?: Op[]; was?: Node[] }; // ops: absent on create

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
