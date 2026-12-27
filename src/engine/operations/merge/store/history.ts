import sql from 'sql-template-tag';
import { mergedSourcePoints, pointSeen, recordMerge, wholeMergePoints } from '../../../versioning/versions/index.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';

// The newest committed revision both points see (none: an empty state), or a newer source point a whole merge into the
// target's lineage recorded and the source point sees: the target holds that state, so changes since it are what is new.
export async function baseRev(q: Q, ours: Point, theirs: Point): Promise<Point> {
  const { rows } = await q.query(sql`
    select branch, seq as rev from rev r where ${pointSeen(ours, sql`r.branch`, sql`r.seq`)} and ${pointSeen(theirs, sql`r.branch`, sql`r.seq`)}
    union all
    ${wholeMergePoints(ours, theirs)}
    order by rev desc
    limit 1
  `);
  return rows[0] ?? { branch: ours.branch, rev: '0' };
}

export const mergedPoints = async (q: Q, ours: Point, theirs: Point): Promise<Point[]> =>
  (await q.query(mergedSourcePoints(ours, theirs))).rows;

// Recorded after the merge's base was read.
export const recordMerged = (q: Q, p: Point, theirs: Point, whole: boolean) => q.query(recordMerge(p, theirs, whole));
