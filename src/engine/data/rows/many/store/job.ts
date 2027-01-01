import sql from 'sql-template-tag';
import { whereSql } from '../../../reads/index.ts';

// The rows a bulk job changes: of table `tbl`, the resolved `uids` or those `where` takes.
export const bulkMatch = (tbl: string, uids: string[] | undefined, where: any) =>
  sql`(v.tbl = ${tbl}::uuid and (${uidsOrWhere(uids, where)}))`;

const uidsOrWhere = (uids: string[] | undefined, where: object | undefined) => (uids ? byUids(uids) : whereSql(where));

const byUids = (uids: string[]) => sql`v.uid = any(${uids}::uuid[])`;

// The uids of table `tbl` removed at a job's generation G (its versions there with no id).
export const removedAtG = (job: { branch: number; seq?: string | null }, tbl: string) =>
  sql`select g.uid from ver g where g.branch = ${job.branch} and g.seq = ${job.seq} and g.tbl = ${tbl}::uuid and g.id is null`;

// Rows a replay removed, by uid (at most a drain's).
export const removedAmong = (uids: string[]) => sql`select unnest(${uids}::uuid[]) as uid`;
