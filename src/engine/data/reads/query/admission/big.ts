import type { Q } from '../../../../foundation/db/index.ts';
import { versionsUpTo } from '../../store/scan.ts';

// `limit table` of the tables found big: versions are never fewer later.
const big = new Set<string>();

// More than `limit` versions: a bounded count, cached once true.
export async function isBig(q: Q, tbl: string, limit: number) {
  const known = big.has(`${limit} ${tbl}`) || !Number.isFinite(limit);
  if (!known && (await versionsUpTo(q, tbl, limit + 1)) > limit) {
    big.add(`${limit} ${tbl}`);
  }

  return big.has(`${limit} ${tbl}`);
}
