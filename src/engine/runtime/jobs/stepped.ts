import { fence } from '../../versioning/branches/index.ts';
import type { JobHandler, JobKind } from './types.ts';
import { saveStep } from './store/worker.ts';
import { SHORT } from './waits.ts';

// Its first transaction only takes it out of `new`, after the writers in flight: a commit that joined the new job has
// committed before its first step reads Head, and a commit's queued run of the same key goes behind it.
export const stepHandler =
  (kind: JobKind): JobHandler =>
  async (c, job) => {
    if (job.state === 'new') {
      await fence(c, job.branch, SHORT);
    }
    const out = job.state !== 'new' && (await kind.step!(c, job));
    await saveStep(c, job, out === true);
    if (typeof out === 'function') {
      return out;
    }
  };
