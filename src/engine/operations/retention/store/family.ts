import sql, { empty } from 'sql-template-tag';
import type { Q } from '../../../foundation/db/index.ts';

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

export const deletedAncestors = (q: Q, branch: number) =>
  q.query(sql`
    select a.name
    from lineage l
    join branch a on a.id = l.ancestor
    where l.branch = ${branch} and a.id <> ${branch} and a.deleted is not null
  `);

// A project by name, its row locked.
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

export const purgedBranches = (q: Q, project: number) => lockedBranches(q, project);
