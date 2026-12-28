import type { Point, Q } from '../../../../foundation/db/index.ts';
import type { Reads } from '../../../../runtime/plugin-host/index.ts';
import { historyReads } from './history.ts';
import { nameReads } from './names.ts';
import { referrerReads } from './referrers.ts';
import { rowReads } from './rows.ts';

// Bound to a transaction (or a read snapshot) and a point: plugins hold no SQL on row versions.
export const reads = (q: Q, p: Point): Reads => ({
  ...rowReads(q, p),
  ...nameReads(q, p),
  ...referrerReads(q, p),
  ...historyReads(q, p),
});
