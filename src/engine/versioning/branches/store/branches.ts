// The branches of a project: a branch's row, the list, a fork.
import sql from 'sql-template-tag';
import { keyword, type Point, type Q } from '../../../foundation/db/index.ts';
import { FOREVER_SQL } from '../../versions/index.ts';

const branchRow = (q: Q, branch: number) => q.query(sql`select * from branch where id = ${branch}`);

// The project of a branch.
export const projectOf = async (q: Q, branch: number): Promise<number> => (await branchRow(q, branch)).rows[0].project;

// The branches of a project, live or deleted, by name.
export const branchList = (q: Q, project: number, deleted: boolean) =>
  q.query(sql`
    select name, nullif(head, 0)::text as head, forked_from::text as "forkedFrom", deleted from branch
    where project = ${project} and deleted is ${keyword(deleted ? 'not null' : 'null')}
    order by name
  `);

// Branch `name` forked at `from` (a revision of branch `from.branch`): its lineage is the parent's cut there, plus itself.
export const insertFork = (q: Q, project: number, from: Point, name: string) =>
  q.query(sql`
    with b as (
      insert into branch (project, name, head, draft, forked_from)
      values (${project}, ${name}, ${from.rev}::bigint, nextval('seq'), nullif(${from.rev}::bigint, 0))
      returning id
    )
    insert into lineage
    select b.id, l.ancestor, least(l.upto, ${from.rev}::bigint) from b, lineage l where l.branch = ${from.branch}
    union all
    select b.id, b.id, ${FOREVER_SQL} from b
  `);
