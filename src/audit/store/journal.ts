// The journal (store/schema.sql): events and edits kept in the recording transaction, read by project, actors erased.
// With store/edits.ts, the only places of the module that run SQL besides reads.ts.
import sql, { type Sql } from 'sql-template-tag';
import { CATALOG, type CallInfo, type Q } from '../../plugins/authoring.ts';

// An event to keep: `project` (else its branch's), `branch` (else the branch its detail names), `job` (a job phase's,
// the squash's, the job a cancel names).
export type Event = {
  op: string;
  level: number;
  project?: number;
  branch?: number;
  rev?: string;
  job?: string;
  detail: object;
};
// The rows a call or a job's step wrote to one table of one branch, by one op (`uids` null: table-wide).
export type Edit = { branch: number; tbl: string; op: string; uids: string[] | null; n: number };
// A read's filter: `level` and the cursor `after` (a record id) as numbers; `edits`: the edits too.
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
// Who a record's actor number is: `{ id }`, or 'unknown' (none), 'erased', 'system'.
export type By = { id: string } | 'unknown' | 'system' | 'erased';
export const byOf = (actor: Sql) => sql`
  case when ${actor} is null then '"unknown"'::jsonb else (
    select case when a.ext is null then '"erased"' when a.ext = '' then '"system"' else jsonb_build_object('id', a.ext) end
    from audit_actor a where a.n = ${actor}
  ) end`;
export const isoOf = (at: Sql) => sql`to_char(${at} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
// The latest name of table `tbl` (a uid).
const nameOf = (tbl: Sql) =>
  sql`(select v.id from ver v where v.uid = ${tbl} and v.tbl = ${CATALOG} and v.id is not null order by v.seq desc limit 1)`;
// A record as a read shows it (audit.ts `AuditEvent`, but its request id); an edit names its table.
const ITEM = sql`
  jsonb_strip_nulls(jsonb_build_object(
    'id', e.id::text, 'recordedAt', ${isoOf(sql`e.at`)}, 'by', ${byOf(sql`e.actor`)}, 'op', e.op,
    'level', (array['off', 'admin', 'changes', 'edits'])[e.level + 1], 'branch', b.name, 'rev', e.rev::text,
    'job', e.job::text, 'rows', e.n, 'table', ${nameOf(sql`e.tbl`)}
  )) || case when e.detail is null then '{}' else jsonb_build_object('detail', e.detail) end as item, e.request_id`;

// A record `e` (an event or an edit) a log's filter keeps; `level`: its level, `table`: whether it names the table.
const kept = (f: Filter, level: Sql, table: Sql) => sql`
  (${f.actor ?? null}::text is null or e.actor = (select n from audit_actor where ext = ${f.actor ?? null}))
  and (${f.branch ?? null}::text is null or e.branch in (select id from branch where name = ${f.branch ?? null}))
  and (${f.table ?? null}::text is null or ${table})
  and (${f.op ?? null}::text is null or e.op = ${f.op ?? null})
  and (${f.level ?? null}::int is null or ${level} = ${f.level ?? null})
  and (${f.job ?? null}::bigint is null or e.job = ${f.job ?? null})
  and (${f.from ?? null}::timestamptz is null or e.at >= ${f.from ?? null})
  and (${f.until ?? null}::timestamptz is null or e.at < ${f.until ?? null})
  and (${f.after ?? null}::bigint is null or e.id < ${f.after ?? null})`;

export const journal = (q: Q, erased: WeakMap<Q, number>) => ({
  // In a job's step the actor is its requester's (the actor of the job's `queued` event); with no such event, and in a
  // recompute, the system. An edit's project is its branch's.
  async keep(call: CallInfo, events: Event[], edits: Edit[]) {
    const step = call.job ?? null;
    await q.query(sql`
      with queued as (
        select actor from audit_event where job = ${step}::bigint and op = 'job' and detail->>'phase' = 'queued'
        order by id limit 1
      ),
      wanted as (
        select coalesce(${call.actor?.id ?? null}::text, case when ${step}::bigint is not null
          and (${call.op} = 'recompute' or not exists (select from queued)) then '' end) as ext
      ),
      known as (select a.n from audit_actor a join wanted w on a.ext = w.ext),
      made as (
        insert into audit_actor (ext)
        select ext from wanted where ext is not null and not exists (select from known)
        on conflict (ext) do update set ext = excluded.ext
        returning n
      ),
      who as (select coalesce((select n from known), (select n from made), (select actor from queued)) as actor),
      e as (
        select * from jsonb_to_recordset(${JSON.stringify(events)}::jsonb)
          as e(op text, level smallint, project int, branch int, rev bigint, job bigint, detail jsonb)
      ),
      kept as (
        insert into audit_event (project, branch, actor, op, level, job, request_id, rev, detail)
        select p.id,
          coalesce(e.branch, (
            select b.id from branch b where b.project = p.id and b.name = e.detail->>'branch'
            order by b.deleted is null desc, b.id desc limit 1
          )),
          (select actor from who), e.op, e.level, e.job, ${call.request ?? null}, e.rev, e.detail
        from e
        cross join lateral (select coalesce(e.project, (select project from branch where id = e.branch)) as id) p
      ),
      w as (
        select * from jsonb_to_recordset(${JSON.stringify(edits)}::jsonb)
          as w(branch int, tbl uuid, op text, uids uuid[], n int)
      )
      insert into audit_edit (project, branch, actor, op, job, tbl, uids, n)
      select (select project from branch where id = w.branch), w.branch, (select actor from who), w.op, ${step}, w.tbl,
        w.uids, w.n
      from w
    `);
  },
  // The records of project `project` (its number, or its name), newest first, `limit` + 1 (the page's helper cuts it):
  // its events, and with `edits` its edits; each side read by its own index.
  async log(project: number | string, f: Filter, limit: number) {
    const number = typeof project === 'number' ? project : null;
    const { rows } = await q.query(sql`
      with p as (select coalesce(${number}::int, (select id from project where name = ${project}::text)) as id),
      records as (
        (select id, at, actor, branch, op, level, job, rev, detail, request_id, null::uuid as tbl, null::int as n
        from audit_event e
        where project = (select id from p) and ${kept(f, sql`e.level`, sql`e.detail->>'table' = ${f.table ?? null}`)}
        order by id desc limit ${limit + 1})
        union all
        (select id, at, actor, branch, op, 3, job, null, null, null, tbl, n
        from audit_edit e
        where ${f.edits === true} and project = (select id from p)
          and ${kept(f, sql`3`, sql`e.tbl in (select uid from ver where tbl = ${CATALOG} and id = ${f.table ?? null})`)}
        order by id desc limit ${limit + 1})
      )
      select ${ITEM} from records e left join branch b on b.id = e.branch order by e.id desc limit ${limit + 1}
    `);
    return rows.map((r) => (r.request_id ? { ...r.item, request: r.request_id } : r.item)); // the core's table name: not in SQL
  },
  // The daily digests of project `project` (its name), newest day first (`from`, `until`: days, UTC), after the first
  // `skip`, `limit` + 1.
  async digests(project: string, f: Filter, skip: number, limit: number) {
    const { rows } = await q.query(sql`
      select jsonb_build_object('day', d.day::text, 'branch', (select name from branch where id = d.branch),
        'by', ${byOf(sql`nullif(d.actor, 0)`)}, 'table', ${nameOf(sql`d.tbl`)}, 'calls', d.calls, 'rows', d.rows) as item
      from audit_digest d
      where d.project = (select id from project where name = ${project})
        and (${f.actor ?? null}::text is null or d.actor = (select n from audit_actor where ext = ${f.actor ?? null}))
        and (${f.branch ?? null}::text is null or d.branch in (select id from branch where name = ${f.branch ?? null}))
        and (${f.from ?? null}::date is null or d.day >= ${f.from ?? null}::date)
        and (${f.until ?? null}::date is null or d.day < ${f.until ?? null}::date)
      order by d.day desc, d.branch, d.actor, d.tbl offset ${skip} limit ${limit + 1}
    `);
    return rows.map((r) => r.item);
  },
  // The actor's id dropped: every record of it reads `erased`. How many records it has is kept for the erase's own event.
  async erase(id: string): Promise<number> {
    const { rows } = await q.query(sql`
      with gone as (update audit_actor set ext = null where ext = ${id} returning n)
      select (select count(*) from audit_event where actor in (select n from gone))::int
        + (select count(*) from audit_edit where actor in (select n from gone))::int as records
    `);
    erased.set(q, rows[0].records);
    return rows[0].records;
  },
});
export type Journal = ReturnType<typeof journal>;
