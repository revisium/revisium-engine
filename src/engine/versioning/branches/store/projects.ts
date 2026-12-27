import sql from 'sql-template-tag';
import { keyword, type Q, type Scope } from '../../../foundation/db/index.ts';
import { FOREVER_SQL } from '../../versions/index.ts';

// A project with its first branch `root` (and its lineage row), in one statement; returns its scope.
export const insertProject = async (q: Q, name: string, root: string): Promise<Scope> =>
  (
    await q.query(sql`
      with p as (
        insert into project (name) values (${name}) returning id
      ),
      b as (
        insert into branch (project, name, head, draft)
        select id, ${root}, 0, nextval('seq') from p
        returning id, project
      )
      insert into lineage
      select id, id, ${FOREVER_SQL} from b
      returning (select project from b)
    `)
  ).rows[0];

export const liveProject = (q: Q, name: string) =>
  q.query(sql`select id from project where name = ${name} and deleted is null`);

export const projectIsLive = async (q: Q, project: number): Promise<boolean> =>
  Boolean((await q.query(sql`select from project where id = ${project} and deleted is null`)).rowCount);

// The projects, live or deleted, by name.
export const projectList = (q: Q, deleted: boolean) =>
  q.query(
    sql`select name, deleted from project where deleted is ${keyword(deleted ? 'not null' : 'null')} order by name`,
  );
