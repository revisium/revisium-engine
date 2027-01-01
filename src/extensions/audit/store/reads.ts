// What the audit module reads of the core, at point `p`: three tables of the storage
// contract (`ver`, `rev`, `lineage`), nothing added to the core's reads. `updatedAt`: when the version was stamped (the
// instant its writer's record carries); `branch`: the branch that wrote the version; `rev`: the revision that first shows
// it on that branch (as `history` labels it), null in a Draft.
import sql from 'sql-template-tag';
import type { Point, Q } from '../../plugins/authoring.ts';

export type Dated = { uid: string; id: string; updatedAt: string; branch: number; rev: string | null };
export type Version = Omit<Dated, 'id'> & { kind: 'added' | 'changed' | 'removed' };

const LABEL = sql`(select min(r.seq)::text from rev r where r.branch = v.branch and r.seq >= v.seq) as rev`;

export const reads = (q: Q, p: Point) => ({
  // Rows `ids` of table `tbl` (a uid) visible at the point.
  dated: async (tbl: string, ids: string[]): Promise<Dated[]> =>
    (
      await q.query(sql`
        select v.uid, v.id, v.updated as "updatedAt", v.branch, ${LABEL}
        from ver v
        where v.tbl = ${tbl} and v.id = any(${ids}::text[]) and visible(v.uid, v.seq, ${p.branch}, ${p.rev})
      `)
    ).rows,
  // The versions of row `id` (the uid that last held it along the lineage) that changed it, newest first, labelled
  // before `after` (a revision number), at most `limit`.
  versions: async (tbl: string, id: string, after?: string, limit = 100): Promise<Version[]> =>
    (
      await q.query(sql`
        with l as (select ancestor, least(upto, ${p.rev}::bigint) as upto from lineage where branch = ${p.branch}),
        t as (
          select v.uid, v.updated, v.branch, v.seq, v.id, ${LABEL}, lead(v.id) over w as pid,
            (v.id, v.data, v.note) is distinct from (lead(v.id) over w, lead(v.data) over w, lead(v.note) over w) as changed
          from ver v
          join l on l.ancestor = v.branch and v.seq <= l.upto
          where v.uid = (select v.uid from ver v join l on l.ancestor = v.branch and v.seq <= l.upto where v.tbl = ${tbl} and v.id = ${id} order by v.seq desc limit 1)
          window w as (order by v.seq desc)
        )
        select uid, updated as "updatedAt", branch, rev,
          case when id is null then 'removed' when pid is null then 'added' else 'changed' end as kind
        from t
        where changed and (${after ?? null}::bigint is null or coalesce(rev::bigint, seq) < ${after ?? null}::bigint)
        order by seq desc
        limit ${limit}
      `)
    ).rows,
});
export type Reads = ReturnType<typeof reads>;
