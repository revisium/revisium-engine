import sql from 'sql-template-tag';
import type { Retention } from '../../../foundation/types/index.ts';
import type { Q } from '../../../foundation/db/index.ts';

// The policy of branch `b` of project `p` (its own, else its project's), as stored.
const POLICY = sql`coalesce(b.retention, p.retention)`;

// In a commit's statement: the seal of what it committed and, with a policy in force, a run of it queued:
// one insert, seal first (a squash runs behind it), no pruning, nothing evaluated. Both
// coalesce while new, so a branch has at most one waiting seal; a run is taken after a quiet spell, a seal at once (it
// reads Head when it runs; its take-out waits for the writers in flight, `stepHandler` of
// runtime/jobs/step-kind-handler.ts).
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
