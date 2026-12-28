import type pg from 'pg';
import { indexDone, writeHoldingJob, type Job, type Renewal } from '../../runtime/jobs/index.ts';
import { holdingIndexName, indexClient } from './held.ts';
import { buildIndex } from './store/physical.ts';
import { unreadyOfTable } from './store/registry.ts';

export async function runIndexJob(c: pg.PoolClient, job: Job, renewal: Renewal): Promise<void> {
  const tbl: string = job.args.tbl;
  const on = await indexClient(c);
  for (let left = true; left;) {
    for (const name of await unreadyOfTable(c, tbl)) {
      await holdingIndexName(on, renewal, name, () => buildIndex(c, name, renewal.lease));
    }
    left = await endedUnlessUnready(c, job.id, tbl, renewal);
  }
}

// Ends only under the job's row lock with nothing unready: a save that registers an index meanwhile either waits for
// that lock or joins this job, so no registered index is left without a builder. True: some are left.
async function endedUnlessUnready(c: pg.PoolClient, id: string, tbl: string, renewal: Renewal): Promise<boolean> {
  return writeHoldingJob(c, id, renewal.lease, async () => {
    const left = (await unreadyOfTable(c, tbl)).length > 0;
    if (!left) {
      await indexDone(c, id);
    }
    return left;
  });
}
