import { rowsAt } from '../../../versioning/versions/index.ts';
import type { Q } from '../../../foundation/db/index.ts';
import { mergedPoints } from '../store/history.ts';
import { row, type Sides, type V } from './planning.ts';

// These rows as the source showed them at each point a merge into the target's lineage recorded and the source point
// sees. A recorded revision is kept by squash, so a squash never changes the answer; a recorded source Draft shows that
// Draft as it is now, which may have changed since the merge.
export async function sourceHistory(q: Q, sides: Sides, uids: string[]): Promise<Map<string, V[]>> {
  const out = new Map<string, V[]>();
  for (const p of await mergedPoints(q, sides.ours, sides.theirs)) {
    for (const [uid, r] of await rowsAt(q, p, uids)) {
      out.set(uid, [...(out.get(uid) ?? []), row(r.id, r.data)]);
    }
  }

  return out;
}
