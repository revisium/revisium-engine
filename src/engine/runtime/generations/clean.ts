import type pg from 'pg';
import { noted } from '../../versioning/call-context/index.ts';
import { saveJob, thenTriesCleared, type Job, type Renewal } from '../jobs/index.ts';
import type { Generation } from './types.ts';
import { advance } from './groups.ts';
import type { Group } from './store/chunks.ts';
import { forgetDirty } from './store/dirty.ts';
import { drop } from './store/fold.ts';

// Deletes the job's rows, seq in (base, seq], a page per step (its group kept in the plan; a revert job has none); once
// both passes are walked, the job ends. A revert's tables created in its Draft (`orphans`) lose their indexes first:
// each walked step that finds one left drops them after its commit (a concurrent drop, each holding its index name under
// the attempt's lease), so a drop that failed, or a worker that died in it, runs again; the step that finds none ends it.
export async function clean(g: Generation, c: pg.PoolClient, job: Job, renewal: Renewal) {
  job.plan ??= { passes: [] };
  job.plan.clean ??= { lo: job.base, hi: job.seq!, pass: 0, cursor: null };
  const rows: Group = job.plan.clean;
  if (rows.walked) {
    return orphansDroppedThenCleaned(g, c, job, renewal);
  }
  const page = await drop(c, job.branch, rows);
  job.scanned += page.n;
  const orphans: string[] = job.args.orphans ?? [];
  const lastPage = !advance(rows, page.cursor);
  if (lastPage && !orphans.length) {
    return cleaned(g, c, job);
  }
  if (lastPage) {
    rows.walked = true;
  }
  await saveJob(c, job);
}

async function orphansDroppedThenCleaned(g: Generation, c: pg.PoolClient, job: Job, renewal: Renewal) {
  const orphans: string[] = job.args.orphans ?? [];
  if (orphans.length && (await g.parts.orphanIndex(c, orphans))) {
    return thenTriesCleared(c, job.id, renewal.lease, () => g.parts.dropOrphanIndexes(c, renewal, orphans));
  }
  return cleaned(g, c, job);
}

async function cleaned(g: Generation, c: pg.PoolClient, job: Job) {
  await forgetDirty(c, job.id);
  const end = terminal(job);
  Object.assign(job, { state: end, seq: null });
  if (end !== 'done') {
    noted('job', () => ({ job: job.id, branch: job.branch, jobKind: job.kind, phase: end }));
  }
  const kind = g.kinds[job.kind];
  if (job.state === 'failed') {
    await kind?.failed?.(c, job);
  }
  await kind?.cleaned?.(c, job);
  for (const owner of g.parts.storages) {
    await owner.cleaned?.(c, job);
  }
  await saveJob(c, job);
}

function terminal(job: Job) {
  if (!job.error) {
    return 'done';
  }
  return job.error.code === 'cancelled' ? 'cancelled' : 'failed';
}
