import type pg from 'pg';
import { alone } from '../../foundation/db/index.ts';
import { SHORT, fence } from '../../versioning/branches/index.ts';
import { saveJob, sweptDone, type Job } from '../jobs/index.ts';
import type { Generation } from './types.ts';
import { SWEEP } from './store/chunks.ts';
import { fold } from './store/fold.ts';

// Folds the rows left at D into G (none after a down-fold): one that has a version at G goes, the others are
// renumbered. Then the kind's DDL, after the commit, and the job is done.
export async function sweep(g: Generation, c: pg.PoolClient, job: Job) {
  await fence(c, job.branch, SHORT);
  const folded = job.plan.folded ? 0 : await fold(c, job, SWEEP);
  job.scanned += folded;
  if (!folded) {
    return () => declared(g, c, job);
  }
  await saveJob(c, job);
}

async function declared(g: Generation, c: pg.PoolClient, job: Job) {
  await alone(c, async () => {
    await g.kinds[job.kind].declare?.(c, job);
    await sweptDone(c, job.id);
  });
}
