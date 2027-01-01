import type { ValidateFunction } from 'ajv';
import type { Select } from '../../../foundation/types/index.ts';
import type { Point, Put, Q } from '../../../foundation/db/index.ts';
import type { Node } from '../../../foundation/schema-model/index.ts';
import type { Ctx, Event, Found, Plugin } from '../../../runtime/plugin-host/index.ts';

export type Table = { uid: string; schema: object; nodes: Node[]; check: ValidateFunction };

export type TableOf = (q: Q, p: Point, name: string) => Promise<Table>;

// The hooks a change goes through, and the table of a part the caller gave by name only.
export type Writer = { plugins: Plugin[]; tableOf: TableOf };

export type RowsEvent = Extract<Event, { kind: 'rows' }>;

// One table's part of a change, rows as stored: `rows` to write (with `was`, the rows as stored by uid: only those that
// differ), `gone` to remove; `t`: the table, when the caller has it.
export type Part = { name: string; t?: Table; rows?: Put[]; was?: Put[]; gone?: Found[] };

// Rows of one table to prepare.
export type TableRows = { name: string; t: Table; rows: Put[] };

// Stored rows of a table and their new form (`out[i]`; null: removed).
export type Replaced = { name: string; was: Found[]; out: (Put | null)[] };

// `all`: every valid row reaches the hooks, not only those written; `bad`: a preview lists invalid rows there and leaves
// them out; `event`: what the rows event says besides the rows; `view`: the context plugins prepare in (a batch: its
// pending rows); `together`: a table's removals are verified as one event (`before`: all of them), not one per row;
// `decided`: the caller checks and repairs the removals' referrers (refs leaves them alone).
export type WriteOpts = {
  all?: boolean;
  bad?: Select[];
  event?: Partial<RowsEvent>;
  view?: Ctx;
  together?: boolean;
  decided?: boolean;
};

// `staged`: the caller checks the removals' referrers and verifies them later (it gets their events).
export type ReplaceOpts = WriteOpts & { staged?: boolean };
