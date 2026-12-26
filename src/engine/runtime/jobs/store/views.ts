// What callers see of jobs: a job's end, its cancel, its info, whether it is gone.
import sql, { type Sql } from 'sql-template-tag';
import type { JobInfo } from '../../../foundation/types/types.ts';
import type { Q } from '../../../foundation/db/index.ts';
import type { Job } from '../types.ts';
import { CATALOG_SQL, visibleAt } from '../../../versioning/versions/index.ts';
import { UNFINISHED } from '../states.ts';
import { FIXED, UNLISTED, array } from './literals.ts';
import { stateOf } from './worker.ts';

// A deleted branch's job is not found.
const ofProject = (project: number) =>
  sql`branch in (select id from branch where project = ${project} and deleted is null)`;

const jobOf = async (q: Q, project: number, id: string) =>
  (await q.query(sql`select state, kind, error, plan from job where id = ${id} and ${ofProject(project)}`)).rows[0];

export const endOf = jobOf;

export const kindOf = jobOf;

export const cancelJob = async (q: Q, project: number, id: string, error: object) =>
  (
    await q.query(sql`
      update job set state = case when state = 'new' then 'cancelled' else 'clean' end, error = ${error}
      where id = ${id} and state in ('new', 'run') and kind not in ${FIXED} and ${ofProject(project)}
      returning id
    `)
  ).rows[0];

// A job with its rows waiting for replay and its time so far, in seconds.
export type JobRow = Omit<Job, 'kind' | 'state'> & {
  kind: JobInfo['kind'];
  state: string;
  started: string | null;
  dirty: number;
  elapsed: number | null;
  retry: JobInfo['retry'] | null;
};

// In id order.
const info = async (q: Q, where: Sql, limit: number | null = null) =>
  (
    await q.query<JobRow>(sql`
      select j.*, (select count(*) from dirty d where d.job = j.id)::int as dirty,
        extract(epoch from now() - j.started)::float as elapsed
      from job j
      where ${where}
      order by j.id
      limit ${limit}
    `)
  ).rows;

// A branch's unfinished jobs (`finished`: its finished ones) after job `after`.
export const branchJobs = (q: Q, branch: number, o: { finished?: boolean; after?: string }, limit: number) =>
  info(
    q,
    sql`j.branch = ${branch} and j.id > ${o.after ?? '0'}::bigint and j.kind <> all(${UNLISTED})
      and j.state ${o.finished ? sql`<> all` : sql`= any`}(${array(UNFINISHED)})`,
    limit,
  );

export const oneJob = (q: Q, project: number, id: string) =>
  info(q, sql`j.id = ${/^\d+$/.test(id) ? id : -1} and j.${ofProject(project)}`);

export const exists = async (q: Q, id: string) => !!(await stateOf(q, id));

// Names of these tables (by uid) in the Draft of the branch, in name order.
export const tableNames = async (q: Q, branch: number, uids: string[]): Promise<string[]> =>
  (
    await q.query(sql`
      select v.id
      from ver v
      join branch b on b.id = ${branch}
      where v.tbl = ${CATALOG_SQL} and v.uid = any(${uids}::uuid[]) and ${visibleAt('v', { branch: sql`b.id`, rev: sql`b.draft` })}
      order by v.id
    `)
  ).rows.map((r) => r.id);
