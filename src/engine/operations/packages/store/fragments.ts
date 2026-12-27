import sql from 'sql-template-tag';
import { visibleAt } from '../../../versioning/versions/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';

// The package's rows at G (`g`), the Draft's rows at the base (`o`), those no package row matches by uid.
export const ofG = (job: Job, tbl: string) => sql`g.branch = ${job.branch} and g.seq = ${job.seq} and g.tbl = ${tbl}`;

export const atD = (job: Job) => visibleAt('o', { branch: job.branch, rev: job.base });

export const unmatched = (job: Job) =>
  sql`not exists (select from ver x where x.uid = o.uid and x.branch = ${job.branch} and x.seq = ${job.seq})`;
