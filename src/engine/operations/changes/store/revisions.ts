import sql from 'sql-template-tag';
import { type Point, type Q, type Scope, revNumber } from '../../../foundation/db/index.ts';
import { inCut } from '../../../versioning/versions/index.ts';

// The parent is the revision before it on its branch; for the first, the fork point.
const LISTED = sql`
  r.seq::text as rev, r.at, jsonb_strip_nulls(jsonb_build_object('pin', r.pin, 'message', r.message)) as given,
  coalesce(
    (select max(x.seq) from rev x where x.branch = r.branch and x.seq < r.seq),
    (select forked_from from branch where id = r.branch)
  )::text as parent`;

export async function revisionRows(q: Q, b: Point, page: { before: string; limit: number }): Promise<any[]> {
  const { rows } = await q.query(sql`
    select ${LISTED}
    from rev r
    where r.branch = ${b.branch} and r.seq < ${page.before}::bigint
    order by r.seq desc
    limit ${page.limit}
  `);
  return rows;
}

// Of a live branch of a live project (of project `s` only, when given): its branch and project, the next kept revision
// of its branch and the live branches forked at it.
export async function revisionRow(q: Q, rev: string, s?: Scope): Promise<any> {
  const { rows } = await q.query(sql`
    select ${LISTED}, b.name as branch, p.name as project,
      (select min(x.seq) from rev x where x.branch = r.branch and x.seq > r.seq)::text as next,
      array(select f.name from branch f where f.forked_from = r.seq and f.deleted is null order by f.name) as forks
    from rev r
    join branch b on b.id = r.branch
    join project p on p.id = b.project
    where r.seq = ${revNumber(rev)} and b.deleted is null and p.deleted is null
      and p.id = coalesce(${s?.project ?? null}::int, p.id)
  `);
  return rows[0];
}

export async function isAncestorPoint(q: Q, from: Point, to: Point): Promise<boolean> {
  const { rows } = await q.query(sql`
    select exists (
      select from lineage l where ${inCut(from.branch, sql`${from.rev}::bigint`, to)}
    ) as x
  `);
  return rows[0].x;
}
