import type pg from 'pg';
import { beginPlain, commit } from '../../foundation/db/index.ts';
import { indexDone, lockJob, type Job, type Renewal } from '../../runtime/jobs/index.ts';
import { buildIndex } from './store/physical.ts';
import { unreadyOfTable } from './store/registry.ts';

export async function runIndexJob(c: pg.PoolClient, job: Job, renewal: Renewal): Promise<void> {
  const tbl: string = job.args.tbl;
  for (let left = true; left;) {
    for (const name of await unreadyOfTable(c, tbl)) {
      await buildIndex(c, name, renewal.lease);
    }
    // Ends only under the job's row lock with nothing unready: a save that registers an index meanwhile either waits
    // for that lock or joins this job, so no registered index is left without a builder.
    await beginPlain(c);
    await lockJob(c, job.id);
    left = (await unreadyOfTable(c, tbl)).length > 0;
    if (!left) {
      await indexDone(c, job.id);
    }
    await commit(c);
  }
}
