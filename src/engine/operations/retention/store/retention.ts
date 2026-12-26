// The SQL of retention (../retention.ts): soft delete, purge, pins, the keep rule of a policy and the squash sweep.
import sql, { empty } from 'sql-template-tag';
import { EngineError, type Retention } from '../../../foundation/types/types.ts';
import { CHUNK, page, walked, type Group } from '../../../runtime/generations/store/chunks.ts';
import { BULK_ON, CATALOG_SQL, FOREVER_SQL, headOf } from '../../../versioning/versions/store/fragments.ts';
import { constant, keyword } from '../../../foundation/db/store/fragments.ts';
import type { Q } from '../../../foundation/db/store.ts';
import { UNFINISHED, UPKEEP_KINDS, firstJob } from '../../../runtime/jobs/store/jobs.ts';
import { noted } from '../../../versioning/calls/store/requests.ts';

// The policy of branch `b` of project `p` (its own, else its project's), as stored.
const POLICY = sql`coalesce(b.retention, p.retention)`;
// In a commit's statement: the seal of what it committed and, with a policy in force, a run of it queued:
// one insert, seal first (a squash runs behind it), no pruning, nothing evaluated. Both
// coalesce while new, so a branch has at most one waiting seal; a run is taken after a quiet spell, a seal at once (it
// reads Head when it runs; its take-out waits for the writers in flight, jobs.ts `stepped`).
export const afterCommit = (branch: number) => sql`j as (
    insert into job (branch, kind, key, retry_at)
    select b.id, k.kind, k.kind, now() + k.quiet
    from branch b
    join project p on p.id = b.project
    cross join (values (1, 'seal', interval '0'), (2, 'squash', interval '200ms')) k(n, kind, quiet)
    where b.id = ${branch} and (k.kind = 'seal' or jsonb_typeof(${POLICY}) = 'object')
    order by k.n
    on conflict (branch, key) where state = 'new' do nothing
  )`;

// The policy in force on a branch (its own, else its project's; "off" or none: null), whether it is deleted, its project.
export const inForce = async (q: Q, branch: number) =>
  (
    await q.query(sql`
      select case when jsonb_typeof(${POLICY}) = 'object' then ${POLICY} end as policy,
        b.deleted is not null as deleted, b.project
      from branch b
      join project p on p.id = b.project
      where b.id = ${branch}
    `)
  ).rows[0] as { policy: Retention | null; deleted: boolean; project: number } | undefined;
export const branchPolicy = (q: Q, branch: number, policy: string | null) =>
  q.query(sql`update branch set retention = ${policy} where id = ${branch}`);
export const projectPolicy = (q: Q, project: number, policy: string | null) =>
  q.query(sql`update project set retention = ${policy} where id = ${project}`);

// Soft delete and restore of branches; the deleted ones of a live project; the deleted ancestors of a branch.
// A branch deleted or restored with the branches below it (a cascade): one scope fact names them all.
const setDeleted = (q: Q, branches: number[], deleted: boolean) => {
  noted('scope', (k) => ({ project: k.project!, branches }));
  return q.query(sql`update branch set deleted = ${deleted ? sql`now()` : sql`null`} where id = any(${branches})`);
};
export const markDeleted = (q: Q, branches: number[]) => setDeleted(q, branches, true);
export const markRestored = (q: Q, branches: number[]) => setDeleted(q, branches, false);
export const deletedAncestors = (q: Q, branch: number) =>
  q.query(sql`
    select a.name
    from lineage l
    join branch a on a.id = l.ancestor
    where l.branch = ${branch} and a.id <> ${branch} and a.deleted is not null
  `);

// A pinned revision is never squashed.
export const pinRev = (q: Q, rev: string, label: string | null) =>
  q.query(sql`update rev set pin = ${label} where seq = ${rev}`);
export const unpinRev = (q: Q, rev: string) => pinRev(q, rev, null);

// Projects: one by name, its row locked; its branches (live, or deleted with it) locked; its soft delete and restore
// (its branches with it); every branch for its purge; the deleted ones.
// A handle's project, by id: not_found once deleted, as every name in it (for the calls that name no branch).
export async function alive(q: Q, project: number) {
  const { rowCount } = await q.query(sql`select from project where id = ${project} and deleted is null`);
  if (!rowCount) throw new EngineError('not_found', 'no such project');
}
export const lockedProject = (q: Q, name: string) =>
  q.query(sql`select id, deleted::text from project where name = ${name} for update`);
// The branches of a project locked: all of them (a purge), or those deleted at `deleted` (null: the live ones).
const lockedBranches = (q: Q, project: number, deleted?: string | null) =>
  q.query(sql`
    select id, forked_from is null as first from branch
    where project = ${project}${deleted === undefined ? empty : sql` and deleted is not distinct from ${deleted}::timestamptz`}
    order by id for update
  `);
export const projectBranches = (q: Q, project: number, deleted: string | null) => lockedBranches(q, project, deleted);
// A project soft deleted with its live branches (`was` null), or restored with the branches deleted with it (`was`: its time).
const setProjectDeleted = (q: Q, project: number, was: string | null) => {
  noted('scope', () => ({ project }));
  const to = was === null ? sql`now()` : sql`null`;
  return q.query(sql`
    with b as (update branch set deleted = ${to} where project = ${project} and deleted is not distinct from ${was}::timestamptz)
    update project set deleted = ${to} where id = ${project}
  `);
};
export const softDeleteProject = (q: Q, project: number) => setProjectDeleted(q, project, null);
export const softRestoreProject = (q: Q, project: number, deleted: string) => setProjectDeleted(q, project, deleted);
export const purgedBranches = (q: Q, project: number) => lockedBranches(q, project);
// The projects, live or deleted, by name.
export const projectList = (q: Q, deleted: boolean) =>
  q.query(
    sql`select name, deleted from project where deleted is ${keyword(deleted ? 'not null' : 'null')} order by name`,
  );

// Branch `name` of a live project (deleted or not) and its descendants by lineage (a grandchild counts), rows locked.
// `root`: the branch named; `first`: the project's first branch (no fork point).
export const family = async (
  q: Q,
  project: number,
  name: string,
): Promise<{ id: number; name: string; deleted: string | null; root: boolean; first: boolean }[]> =>
  (
    await q.query(sql`
      select b.id, b.name, b.deleted::text, b.id = r.id as root, b.forked_from is null as first
      from branch r
      join lineage l on l.ancestor = r.id
      join branch b on b.id = l.branch
      where r.project = ${project} and r.name = ${name} and (select deleted from project where id = ${project}) is null
      order by b.id
      for update of b
    `)
  ).rows;

// The branches of a purge: none may have an unfinished job (index builds included; a squash ends by itself on a deleted
// branch), no stored request may name one of their jobs (its retry would replay a job that is gone). The purge is a job of `root`.
export async function admitPurge(
  q: Q,
  project: number,
  branches: number[],
  root: number,
  args: object,
): Promise<string> {
  noted('scope', () => ({ project, branches }));
  const j = await firstJob(q, branches, UNFINISHED, null, UPKEEP_KINDS);
  if (j) throw new EngineError('job_pending', `job ${j.id} is unfinished`);
  const named = await q.query(sql`
    select from job j
    where j.branch = any(${branches})
      and exists (select from request r where r.result #>> '{}' = j.id::text and r.project = ${project})
  `);
  if (named.rowCount)
    throw new EngineError('invalid_state', 'a stored request names a job of these branches: forgetRequests first');
  return String(
    (await q.query(sql`insert into job (branch, kind, args) values (${root}, 'purge', ${args}) returning id`)).rows[0]
      .id,
  );
}

// Purge steps. Up to CHUNK versions of the branches deleted; returns how many and the uids of the tables whose catalog rows went.
export async function dropVersions(q: Q, branches: number[]): Promise<{ n: number; tables: string[] }> {
  await q.query(BULK_ON);
  return (
    await q.query(sql`
      with d as (
        delete from ver v
        using (select uid, branch, seq from ver where branch = any(${branches}) limit ${constant(CHUNK)}) x
        where v.uid = x.uid and v.branch = x.branch and v.seq = x.seq
        returning v.tbl, v.uid
      )
      select count(*)::int as n, coalesce(array_agg(distinct uid) filter (where tbl = ${CATALOG_SQL}), '{}') as tables
      from d
    `)
  ).rows[0];
}
// The last step: what is left of the branches, their purge job with it; of a project, also the project with its requests.
export async function purged(q: Q, branches: number[], project?: number) {
  await q.query(sql`
    with a as (delete from stale where branch = any(${branches})),
    b as (delete from touch where branch = any(${branches})),
    s as (delete from sealed where branch = any(${branches})),
    c as (delete from continued where branch = any(${branches})),
    m as (delete from merged where branch = any(${branches}) or source = any(${branches})),
    j as (delete from job where branch = any(${branches})),
    r as (delete from rev where branch = any(${branches})),
    l as (delete from lineage where branch = any(${branches}))
    delete from branch where id = any(${branches})
  `);
  if (project === undefined) return;
  await q.query(sql`delete from project where id = ${project}`);
}

// Every revision of the branch with the reasons it is kept, by `policy` and floor `before` (a number or null); none = it
// would go. Rules keep by union (restic); periods in UTC, only those with a revision count; within: from the newest one.
const keeping = (branch: number, policy: string, before: string | null) => sql`
    with r as (
      select seq, at, pin, row_number() over (order by seq desc) as nl, row_number() over (order by seq) as nf,
        max(at) over () as newest
      from rev
      where branch = ${branch}
    ),
    b as (
      select r.seq, k.reason, x.n, date_trunc(k.unit, r.at at time zone 'utc') as period
      from r
      cross join (values ('hourly', 'hour'), ('daily', 'day'), ('weekly', 'week'), ('monthly', 'month'), ('yearly', 'year')) k(reason, unit)
      cross join lateral (select (${policy}::jsonb ->> ('keep' || initcap(k.reason)))::int as n) x
      where x.n is not null
    ),
    why as (
      select seq, 'head' as reason from r where seq = ${headOf(branch)}
      union all select seq, 'pin:' || pin from r where pin is not null
      union all select upto, 'fork:' || f.name from lineage l join branch f on f.id = l.branch where l.ancestor = ${branch} and l.branch <> ${branch}
      union all select upto, 'merge:' || t.name from merged m join branch t on t.id = m.branch where m.source = ${branch}
      union all select seq, 'after' from r where seq >= ${before}::bigint
      union all select seq, 'last' from r where nl <= (${policy}::jsonb ->> 'keepLast')::int
      union all select seq, 'first' from r where nf <= (${policy}::jsonb ->> 'keepFirst')::int
      union all select seq, 'within' from r where at > newest - (${policy}::jsonb ->> 'keepWithin')::interval
      union all
      select seq, reason
      from (
        select seq, reason, n, row_number() over (partition by reason, period order by seq desc) as i,
          dense_rank() over (partition by reason order by period desc) as d
        from b
      ) x
      where i = 1 and d <= n
    )
    select r.seq::text as rev, r.at, coalesce(array_agg(w.reason order by w.reason) filter (where w.reason is not null), '{}') as keep
    from r
    left join why w on w.seq = r.seq
    group by r.seq, r.at
    order by r.seq`;
export const keep = async (
  q: Q,
  branch: number,
  policy: object,
  before: string | null,
): Promise<{ rev: string; at: Date; keep: string[] }[]> =>
  (await q.query(keeping(branch, JSON.stringify(policy), before))).rows;

// The deciding step, under the project lock and the branch row: of these revisions, those still unprotected (Head, a pin, a
// fork or merge point may have come meanwhile) and below the floor are removed; returns them (oldest first) and the groups
// the sweep walks.
export async function forget(q: Q, branch: number, revs: string[], before: string | null) {
  const { rows } = await q.query(sql`
    with gone as (
      delete from rev r
      where r.branch = ${branch} and r.seq = any(${revs}::bigint[]) and r.pin is null
        and r.seq < coalesce(${before}::bigint, ${FOREVER_SQL})
        and r.seq <> ${headOf(branch)}
        and not exists (select from lineage l where l.ancestor = ${branch} and l.branch <> ${branch} and l.upto = r.seq)
        and not exists (select from merged m where m.source = ${branch} and m.upto = r.seq)
      returning seq
    )
    select seq::text from gone order by seq
  `);
  const removed: string[] = rows.map((r) => r.seq);
  noted('squash', () => ({ branch, removed }));
  const groups: Group[] = (
    await q.query(sql`
      select min(d)::text as lo, x.hi::text as hi, 0 as pass, null as cursor
      from unnest(${removed}::bigint[]) d
      cross join lateral (select min(seq) as hi from rev where branch = ${branch} and seq > d) x
      group by x.hi
      order by x.hi
    `)
  ).rows;
  return { removed, groups };
}

// One sweep chunk of a group: the version before each n of the page goes when no revision of
// the branch lies in [its number, n's). Versions written at lo are not walked: the one before such a version has its own
// revision kept, or was examined when its revision went. The one before a removed version then ends at the next one
// left. The newest version of a row is never removed. Triggers off: nothing here is a change. Returns the cursor (null: done).
export async function sweep(
  q: Q,
  branch: number,
  g: Group,
): Promise<{ n: number; deleted: number; cursor: string[] | null }> {
  const { n, counted } = page(branch, g);
  await q.query(BULK_ON);
  const {
    rows: [r],
  } = await q.query(sql`
    with ${n},
    p as (
      select p.uid, p.seq, n.seq as e
      from n
      cross join lateral (
        select uid, seq from ver p where p.uid = n.uid and p.branch = ${branch} and p.seq < n.seq order by p.seq desc limit 1
      ) p
      where not exists (select from rev r where r.branch = ${branch} and r.seq >= p.seq and r.seq < n.seq)
    ),
    d as (
      delete from ver v using p
      where v.uid = p.uid and v.branch = ${branch} and v.seq = p.seq
      returning p.uid, p.e
    )
    select (select json_agg(d) from d) as d, ${counted}
  `);
  if (r.d)
    // the largest end per predecessor
    await q.query(sql`
      update ver v set ended = x.e
      from (
        select uid, prev, max(e) as e
        from (
          select d.uid, d.e, (select max(w.seq) from ver w where w.uid = d.uid and w.branch = ${branch} and w.seq < d.e) as prev
          from json_to_recordset(${JSON.stringify(r.d)}) d(uid uuid, e bigint)
        ) y
        group by uid, prev
      ) x
      where v.uid = x.uid and v.branch = ${branch} and v.seq = x.prev
    `);
  return { ...walked(r), deleted: r.d?.length ?? 0 };
}

// The seal: the branch's versions not sealed yet, (sealed, head], as one group; one chunk of it, where each version
// of the page ends the one before it on the branch (`ended`; found by uid on the primary key, whatever the statistics say:
// the page is joined as a function's rows, whose fixed estimate keeps a nested loop of key probes; an array of the page's
// uids in the probe's index condition was sorted again for every probe, ~170 ms a chunk of rows without predecessors);
// the mark moved once the group is walked.
export const unsealed = async (q: Q, branch: number): Promise<Group> =>
  (
    await q.query(sql`
      select coalesce(s.upto, 0)::text as lo, b.head::text as hi, 0 as pass, null as cursor
      from branch b
      left join sealed s on s.branch = b.id
      where b.id = ${branch}
    `)
  ).rows[0];
export async function sealChunk(q: Q, branch: number, g: Group): Promise<{ n: number; cursor: string[] | null }> {
  const { n, counted } = page(branch, g);
  const {
    rows: [r],
  } = await q.query(sql`
    with ${n},
    p as (
      select n.uid, n.seq as e, (select max(w.seq) from ver w where w.uid = n.uid and w.branch + 0 = ${branch} and w.seq < n.seq) as prev
      from n
    ),
    u as (
      update ver v set ended = x.e
      from json_to_recordset((select json_agg(p) from p)) x(uid uuid, prev bigint, e bigint)
      where v.uid = x.uid and v.branch = ${branch} and v.seq = x.prev and v.ended is null
    )
    select ${counted}
  `);
  return walked(r);
}
export const sealedUpTo = (q: Q, branch: number, upto: string) =>
  q.query(sql`insert into sealed values (${branch}, ${upto}) on conflict (branch) do update set upto = excluded.upto`);
