import sql, { type Sql } from 'sql-template-tag';
import { CATALOG, type Point, type Q } from '../../plugins/authoring.ts';
import { byOf, isoOf, type By } from './fragments.ts';
import type { Dated } from './reads.ts';

// How many changed rows `editors` joins.
const PAGE = 10_000;

export type Writer = { by: By; op: string; recordedAt: string; job?: string };

export type Revision = { rev: string; by: By; message?: string; partial: boolean };

// The revision that shows the row: none in a Draft.
export type Blame = { writer?: Writer; revision?: Revision };

export type Editors = { items: { by: By; rows: number }[]; more?: true };

export type Stamped = Omit<Dated, 'id'> & { kind?: string };

// `l`: the branches the point sees and its project.
const lineage = (p: Point) => sql`
  l as (select array_agg(ancestor) as branches, (select project from branch where id = ${p.branch}) as project
    from lineage where branch = ${p.branch})`;

// The `columns` of the edit that stamped version `x`'s `updatedAt` (a removal's: the removal at or after it), among the
// branches the point sees: the version's own branch first, an edit of the row before a table-wide one, the later first.
const stamped = (columns: Sql) => sql`
  select ${columns}
  from audit_edit w, l
  where w.project = l.project and w.at >= x.at and w.at < case when x.removed then 'infinity' else x.at + '1 ms' end
    and w.branch = any(l.branches) and (w.op = 'remove') = x.removed and w.op <> 'rename'
    and (w.uids @> array[x.uid] or (w.uids is null and w.tbl = x.tbl))
  order by (w.branch = x.branch) desc, (w.uids is null), w.id desc
  limit 1`;

const WRITER = sql`jsonb_build_object('by', ${byOf(sql`w.actor`)}, 'op', w.op, 'recordedAt', ${isoOf(sql`w.at`)}, 'job', w.job::text)`;

// The revision of version `x` with its commit's event (none: `by` 'unknown').
const REVISION = sql`
  select jsonb_build_object('rev', r.seq::text, 'by', ${byOf(sql`e.actor`)}, 'message', r.message,
    'partial', coalesce(e.detail ? 'partial', false))
  from rev r
  left join audit_event e on e.project = (select project from l) and e.rev = r.seq
    and e.op in ('commit', 'publishChangeSet')
  where r.seq = x.rev`;

export async function writersOf(q: Q, p: Point, tbl: string, versions: Stamped[]): Promise<Blame[]> {
  const given = versions.map((v) => ({ ...v, tbl, removed: v.kind === 'removed' }));
  const { rows } = await q.query(sql`
    with ${lineage(p)}
    select jsonb_strip_nulls(jsonb_build_object('writer', (${stamped(WRITER)}), 'revision', (${REVISION}))) as shown
    from rows from (jsonb_to_recordset(${JSON.stringify(given)}::jsonb)
      as (uid uuid, tbl uuid, "updatedAt" timestamptz, branch int, rev bigint, removed boolean))
      with ordinality as x(uid, tbl, at, branch, rev, removed, i)
    order by x.i
  `);
  return rows.map((r) => r.shown);
}

// The rows that differ at the point from the revision before it (a Draft: from Head) and were stamped anew (a
// migration keeps a row's `updatedAt`: a row it only rewrote is not counted), counted per writer; of the first PAGE.
export async function editorsAt(q: Q, p: Point): Promise<Editors> {
  const { rows } = await q.query(sql`
    with ${lineage(p)}, ${changedSince(p)}
    select ${byOf(sql`w.actor`)} as by, count(*)::int as rows, (select count(*) from changed) > ${PAGE} as more
    from (select * from changed limit ${PAGE}) x
    left join lateral (${stamped(sql`w.actor`)}) w on true
    group by w.actor
    order by rows desc, w.actor
  `);
  const items = rows.map(({ by, rows }) => ({ by, rows }));
  return rows[0]?.more ? { items, more: true } : { items };
}

// `before`: the revision before the point; `changed`: its rows changed since, a removed one dated by that revision.
function changedSince(p: Point) {
  return sql`
    before as (
      select coalesce(max(r.seq), 0) as seq, coalesce(max(r.at), '-infinity') as at
      from rev r join lineage a on a.ancestor = r.branch and r.seq <= a.upto
      where a.branch = ${p.branch} and r.seq < ${p.rev}
    ),
    changed as (
      select t.uid, t.tbl, t.branch, t.id is null as removed,
        case when t.id is null then (select at from before) else t.updated::timestamptz end as at
      from ver t
      left join lateral (
        select * from ver f where f.uid = t.uid and visible(f.uid, f.seq, ${p.branch}, (select seq from before))
      ) f on true
      where t.branch = ${p.branch} and t.seq > (select seq from before) and t.seq <= ${p.rev} and t.tbl <> ${CATALOG}
        and visible(t.uid, t.seq, ${p.branch}, ${p.rev}) and (f.id, f.data) is distinct from (t.id, t.data)
        and (f.id is distinct from t.id or f.updated is distinct from t.updated)
      limit ${PAGE + 1}
    )`;
}
