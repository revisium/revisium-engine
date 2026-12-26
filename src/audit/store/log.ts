import sql, { type Sql } from 'sql-template-tag';
import { CATALOG, type Q } from '../../plugins/authoring.ts';
import { byOf, isoOf, nameOf } from './fragments.ts';

// `level` and the cursor `after` (a record id) as numbers; `edits`: the edits too.
export type Filter = {
  actor?: string;
  branch?: string;
  table?: string;
  op?: string;
  level?: number;
  job?: string;
  from?: string;
  until?: string;
  after?: string;
  edits?: boolean;
};

// A filter's value as a parameter: an absent one is null.
const given = (value?: string | number) => value ?? null;

// A record as a read shows it (AuditEvent), but its request id; an edit names its table.
const ITEM = sql`
  jsonb_strip_nulls(jsonb_build_object(
    'id', e.id::text, 'recordedAt', ${isoOf(sql`e.at`)}, 'by', ${byOf(sql`e.actor`)}, 'op', e.op,
    'level', (array['off', 'admin', 'changes', 'edits'])[e.level + 1], 'branch', b.name, 'rev', e.rev::text,
    'job', e.job::text, 'rows', e.n, 'table', ${nameOf(sql`e.tbl`)}
  )) || case when e.detail is null then '{}' else jsonb_build_object('detail', e.detail) end as item, e.request_id`;

// Whether the filter keeps record `e` (an event or an edit) of level `level`; `table`: whether it names the table.
const kept = (f: Filter, level: Sql, table: Sql) => sql`
  (${given(f.actor)}::text is null or e.actor = (select n from audit_actor where ext = ${given(f.actor)}))
  and (${given(f.branch)}::text is null or e.branch in (select id from branch where name = ${given(f.branch)}))
  and (${given(f.table)}::text is null or ${table})
  and (${given(f.op)}::text is null or e.op = ${given(f.op)})
  and (${given(f.level)}::int is null or ${level} = ${given(f.level)})
  and (${given(f.job)}::bigint is null or e.job = ${given(f.job)})
  and (${given(f.from)}::timestamptz is null or e.at >= ${given(f.from)})
  and (${given(f.until)}::timestamptz is null or e.at < ${given(f.until)})
  and (${given(f.after)}::bigint is null or e.id < ${given(f.after)})`;

// Project `project` by number or name; newest first, `limit` + 1; each side read by its own index.
export async function logOf(q: Q, project: number | string, f: Filter, limit: number) {
  const number = typeof project === 'number' ? project : null;
  const { rows } = await q.query(sql`
    with p as (select coalesce(${number}::int, (select id from project where name = ${project}::text)) as id),
    records as (
      (select id, at, actor, branch, op, level, job, rev, detail, request_id, null::uuid as tbl, null::int as n
      from audit_event e
      where project = (select id from p) and ${kept(f, sql`e.level`, sql`e.detail->>'table' = ${given(f.table)}`)}
      order by id desc limit ${limit + 1})
      union all
      (select id, at, actor, branch, op, 3, job, null, null, null, tbl, n
      from audit_edit e
      where ${f.edits === true} and project = (select id from p)
        and ${kept(f, sql`3`, sql`e.tbl in (select uid from ver where tbl = ${CATALOG} and id = ${given(f.table)})`)}
      order by id desc limit ${limit + 1})
    )
    select ${ITEM} from records e left join branch b on b.id = e.branch order by e.id desc limit ${limit + 1}
  `);
  return rows.map((r) => (r.request_id ? { ...r.item, request: r.request_id } : r.item));
}

// Project `project` by name, newest day first, after the first `skip`, `limit` + 1.
export async function digestsOf(q: Q, project: string, f: Filter, page: { skip: number; limit: number }) {
  const { rows } = await q.query(sql`
    select jsonb_build_object('day', d.day::text, 'branch', (select name from branch where id = d.branch),
      'by', ${byOf(sql`nullif(d.actor, 0)`)}, 'table', ${nameOf(sql`d.tbl`)}, 'calls', d.calls, 'rows', d.rows) as item
    from audit_digest d
    where d.project = (select id from project where name = ${project})
      and (${given(f.actor)}::text is null or d.actor = (select n from audit_actor where ext = ${given(f.actor)}))
      and (${given(f.branch)}::text is null or d.branch in (select id from branch where name = ${given(f.branch)}))
      and (${given(f.from)}::date is null or d.day >= ${given(f.from)}::date)
      and (${given(f.until)}::date is null or d.day < ${given(f.until)}::date)
    order by d.day desc, d.branch, d.actor, d.tbl offset ${page.skip} limit ${page.limit + 1}
  `);
  return rows.map((r) => r.item);
}
