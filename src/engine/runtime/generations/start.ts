import type pg from 'pg';
import { freshStatistics, type Q } from '../../foundation/db/index.ts';
import { fence } from '../../versioning/branches/index.ts';
import { SHORT, saveJob, type Job, type Pass } from '../jobs/index.ts';
import type { Generation, Kind } from './types.ts';
import { stepAt } from './step.ts';
import { nextGeneration } from './store/fold.ts';
import { estimate } from './store/rows.ts';

// Waits for the writers in flight (later ones are recorded), takes G and lets the kind stage its schemas and plan.
export async function start(g: Generation, c: pg.PoolClient, job: Job) {
  await freshStatistics(c);
  await fence(c, job.branch, SHORT);
  const b = await nextGeneration(c, job.branch);
  Object.assign(job, { base: b.draft, seq: b.g });
  const s = stepAt(g, c, job);
  job.plan = await s.kind.start!(s.ctx, job);
  Object.assign(job, { state: 'run', pass: 0, cursor: null, total: await expected(c, job, s.kind) });
  await saveJob(c, job);
}

// What its passes will read: the Draft rows of each table (estimated on the statistics `start` refreshed), plus what
// the kind counts itself (an import's lines).
async function expected(q: Q, job: Job, kind: Kind) {
  const scans = job.plan.passes.filter((p) => p.step === 'transform' || p.step === 'derive');
  let total = job.plan.total ?? 0;
  for (const p of scans) {
    total += await estimate(q, job, p.tbl, scanned(kind, job, p));
  }
  return total;
}

// A kind that reads only the rows it matches.
function scanned(kind: Kind, job: Job, p: Pass) {
  if (kind.only && p.step === 'derive') {
    return kind.match!(job);
  }
  return undefined;
}
