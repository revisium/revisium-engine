// Jobs without a generation: a step kind (retention's purge, squash, seal).
import pg from 'pg';
import type { Job, Kind } from './jobs.ts';
import { saveStep } from './store/jobs.ts';
import { fence } from '../../versioning/versions/store/versions.ts';
import { SHORT } from '../generations/generation.ts';

// A step kind: its first transaction only takes it out of `new` (a commit's queued run of the same key goes behind it),
// after the writers in flight: a commit that joined the new job has committed before its first step reads Head.
export async function stepped(kind: Kind, c: pg.PoolClient, job: Job) {
  if (job.state === 'new') await fence(c, job.branch, SHORT);
  const out = job.state !== 'new' && (await kind.step!(c, job));
  await saveStep(c, job, out === true);
  return typeof out === 'function' ? out : undefined;
}
