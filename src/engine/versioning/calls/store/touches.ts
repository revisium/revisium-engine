import sql from 'sql-template-tag';
import type { Point, Q } from '../../../foundation/db/index.ts';

export async function touchCount(q: Q, p: Point): Promise<number> {
  const { rows } = await q.query(
    sql`select coalesce(sum(k), 0) as n from touch where branch = ${p.branch} and draft = ${p.rev}`,
  );
  return Number(rows[0].n);
}

// Every 1,024th touch also folds the committed touches it sees into one row of their sum, so the version reads few
// rows. The sum holds: a touch in flight is not seen, so it stays; of two folding at once the second skips what the
// first deleted and never sees its sum.
const touch = (p: Point) => sql`
  with t as (insert into touch (branch, draft) values (${p.branch}, ${p.rev}) returning n % 1024 = 0 as folds),
  d as (delete from touch where branch = ${p.branch} and draft = ${p.rev} and (select folds from t) returning k)
  insert into touch (branch, draft, k)
  select ${p.branch}, ${p.rev}, sum(k) from d having count(*) > 0`;

export const touchDraft = (q: Q, p: Point) => q.query(touch(p));

// A statement of the branch's own: its Draft's touches go when the Draft gets a new number.
export const touchesGone = (branch: number) => sql`delete from touch where branch = ${branch}`;
