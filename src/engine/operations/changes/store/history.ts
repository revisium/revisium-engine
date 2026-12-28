import sql from 'sql-template-tag';
import type { LogEntry } from '../../../foundation/types/index.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';
import { lineageJoin } from '../../../versioning/versions/index.ts';

export type HistoryRow = {
  rev: string;
  branch: string;
  at: Date | null;
  id: string | null;
  pid: string | null;
  data: { log?: LogEntry[] } | null;
  pdata: { log?: LogEntry[] } | null;
  own: boolean;
  rows: number;
  name: string | null;
};

export type HistoryRead = { uid: string; withRows: boolean; before: string; limit: number };

// Every version of row `uid` in the lineage of point `p` with the one before it, labelled with the first revision of its
// branch at or after its number (a squash leaves a change written in a removed revision to the kept one that first
// shows it; else the label is its own number); the changes labelled before `before`. CTEs `l` (the cut), `t`, `c`.
const versions = (p: Point, uid: string, before: string) => sql`
  l as (select ancestor, least(upto, ${p.rev}::bigint) as upto from lineage where branch = ${p.branch}),
  t as (
    select v.seq, v.branch, v.id, v.data, v.note, lead(v.id) over w as pid, lead(v.data) over w as pdata, lead(v.note) over w as pnote
    from ver v
    join l on l.ancestor = v.branch and v.seq <= l.upto
    where v.uid = ${uid}
    window w as (order by v.seq desc)
  ),
  c as (
    select t.*, x.label
    from t
    cross join lateral (select coalesce(min(r.seq), t.seq) as label from rev r where r.branch = t.branch and r.seq >= t.seq) x
    where (id is distinct from pid or data is distinct from pdata or note is distinct from pnote) and x.label < ${before}::bigint
  )`;

// With rows: the revisions of the lineage (and the Draft itself) with the table's change if any; else the changes alone.
const pointsWithRows = (p: Point, before: string) => sql`
  select x.*, c.id, c.pid, c.data, c.pdata, c.seq is not null as own
  from (
    select r.seq, r.branch, r.at from rev r join l on l.ancestor = r.branch and r.seq <= l.upto and r.seq < ${before}::bigint
    union all
    select ${p.rev}::bigint, ${p.branch}::int, null::timestamptz
    where ${p.rev}::bigint < ${before}::bigint and not exists (select from rev where seq = ${p.rev}::bigint)
  ) x
  left join c on c.label = x.seq`;

const CHANGES = sql`
  select c.label as seq, r.branch, r.at, c.id, c.pid, c.data, c.pdata, true as own
  from c
  left join rev r on r.seq = c.label`;

// The uid that last held `id` in table `tbl` along the lineage (the row as it is at the point, or as it was before removal).
export async function lastUidOf(q: Q, p: Point, tbl: string, id: string): Promise<string | undefined> {
  const { rows } = await q.query(sql`
    select v.uid
    from ver v
    ${lineageJoin('v', { branch: p.branch, rev: sql`${p.rev}::bigint` })}
    where v.tbl = ${tbl} and v.id = ${id}
    order by v.seq desc
    limit 1
  `);
  return rows[0]?.uid;
}

// Up to `limit` entries newest first.
export async function historyRows(q: Q, p: Point, r: HistoryRead): Promise<HistoryRow[]> {
  const points = r.withRows ? pointsWithRows(p, r.before) : CHANGES;
  const { rows } = await q.query(sql`
    with ${versions(p, r.uid, r.before)},
    p as (${points})
    select p.seq::text as rev, b.name as branch, p.at, p.id, p.pid, p.data, p.pdata, p.own, n.rows,
      case when ${r.withRows} then (select id from t where t.seq <= p.seq and t.id is not null order by t.seq desc limit 1) end as name
    from p
    join branch b on b.id = coalesce(p.branch, ${p.branch}::int)
    left join lateral (
      select count(*)::int as rows
      from ver
      where ${r.withRows}::boolean and branch = p.branch and tbl = ${r.uid} and seq <= p.seq
        and seq > coalesce((select max(r.seq) from rev r where r.branch = p.branch and r.seq < p.seq), 0)
    ) n on true
    where p.seq >= (select min(label) from c) and (p.own or n.rows > 0)
    order by p.seq desc
    limit ${r.limit}
  `);
  return rows;
}
