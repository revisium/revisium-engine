// A merge's base revision and the merges recorded in `merged`.
import sql from 'sql-template-tag';
import { inCut, type Reader } from '../../../versioning/versions/index.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';

// The newest committed revision both points see (none: an empty state), or a newer source point a whole merge into the
// target's lineage recorded and the source point sees: the target holds that state, so changes since it are what is new.
export async function baseRev(q: Q, ours: Point, theirs: Point): Promise<Point> {
  // Reader `who` sees the point (`branch`, `seq`).
  const sees = (who: Reader, branch: unknown, seq: unknown) =>
    sql`exists (select from lineage l where ${inCut(branch, seq, who)})`;
  const { rows } = await q.query(sql`
    select branch, seq as rev from rev r where ${sees(ours, sql`r.branch`, sql`r.seq`)} and ${sees(theirs, sql`r.branch`, sql`r.seq`)}
    union all
    select source, upto from merged m
    where m.whole and ${sees(ours, sql`m.branch`, sql`m.at`)} and ${sees(theirs, sql`m.source`, sql`m.upto`)}
    order by rev desc
    limit 1
  `);
  return rows[0] ?? { branch: ours.branch, rev: '0' };
}

// The source points a merge into the target's lineage recorded and the source point sees (merge.ts `history`).
export const mergedPoints = async (q: Q, ours: Point, theirs: Point): Promise<Point[]> =>
  (
    await q.query(sql`
      select m.source as branch, m.upto::text as rev
      from merged m
      join lineage l on ${inCut(sql`m.source`, sql`m.upto`, theirs)}
      where m.branch in (select ancestor from lineage where branch = ${ours.branch})
    `)
  ).rows;

// A merge of `theirs` into the Draft `p`, recorded after its base was read; `whole`: no selection, and a revision.
export const recordMerged = (q: Q, p: Point, theirs: Point, whole: boolean) =>
  q.query(sql`
    insert into merged values (${p.branch}, ${theirs.branch}, ${theirs.rev}, ${p.rev}, ${whole})
    on conflict (branch, source, upto) do update set at = ${p.rev}, whole = true where ${whole}
  `);
