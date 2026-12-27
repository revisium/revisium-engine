import sql from 'sql-template-tag';
import type { Point } from '../../../foundation/db/index.ts';
import { headOf, inCut, pointSeen } from './visibility.ts';

// The merges in a branch's Draft stop being whole (a full revert, a partial commit or revert): the next merge's base is
// not their point.
export const unmerged = (branch: number) =>
  sql`
    update merged set whole = false
    where branch = ${branch} and at > ${headOf(branch)}`;

// The source points of whole merges into the lineage of `ours` that `theirs` sees: candidates for a merge's base.
export const wholeMergePoints = (ours: Point, theirs: Point) =>
  sql`select source, upto from merged m
    where m.whole and ${pointSeen(ours, sql`m.branch`, sql`m.at`)} and ${pointSeen(theirs, sql`m.source`, sql`m.upto`)}`;

// The source points a merge into the lineage of `ours` recorded and `theirs` sees.
export const mergedSourcePoints = (ours: Point, theirs: Point) =>
  sql`
      select m.source as branch, m.upto::text as rev
      from merged m
      join lineage l on ${inCut(sql`m.source`, sql`m.upto`, theirs)}
      where m.branch in (select ancestor from lineage where branch = ${ours.branch})
    `;

// A merge of `theirs` into the Draft `p`; `whole`: no selection, and a revision.
export const recordMerge = (p: Point, theirs: Point, whole: boolean) =>
  sql`
    insert into merged values (${p.branch}, ${theirs.branch}, ${theirs.rev}, ${p.rev}, ${whole})
    on conflict (branch, source, upto) do update set at = ${p.rev}, whole = true where ${whole}
  `;
