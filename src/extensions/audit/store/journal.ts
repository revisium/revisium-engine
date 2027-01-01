import sql from 'sql-template-tag';
import type { CallInfo, Q } from '../../plugins/authoring.ts';

// `project` (else its branch's), `branch` (else the branch its detail names), `job` (a job phase's, the squash's, the
// job a cancel names).
export type Event = {
  op: string;
  level: number;
  project?: number;
  branch?: number;
  rev?: string;
  job?: string;
  detail: object;
};

// `uids` null: table-wide.
export type Edit = { branch: number; tbl: string; op: string; uids: string[] | null; n: number };

export async function keepRecords(q: Q, call: CallInfo, events: Event[], edits: Edit[]): Promise<void> {
  const step = call.job ?? null;
  await q.query(sql`
    with ${actorOf(call)},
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
}

// `who`: the call's actor; in a job's step its requester's (the actor of the job's `queued` event); with no such event,
// and in a recompute, the system.
function actorOf(call: CallInfo) {
  const step = call.job ?? null;
  return sql`
    queued as (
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
    who as (select coalesce((select n from known), (select n from made), (select actor from queued)) as actor)`;
}
