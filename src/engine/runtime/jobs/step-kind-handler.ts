import { SHORT, fence } from '../../versioning/branches/index.ts';
import type { JobHandler, StepKind } from './types.ts';
import { saveStep } from './store/worker.ts';
import { thenTriesCleared } from './fence.ts';

// Its first transaction only takes it out of `new`, after the writers in flight: a commit that joined the new job has
// committed before its first step reads Head, and a commit's queued run of the same key goes behind it.
export const stepHandler =
  (kind: StepKind): JobHandler =>
  async (c, job, renewal) => {
    if (job.state === 'new') {
      await fence(c, job.branch, SHORT);
    }
    const out = job.state !== 'new' && (await kind.step(c, job, renewal));
    const after = typeof out === 'function';
    await saveStep(c, job, out === true, after);
    if (after) {
      return thenTriesCleared(c, job.id, renewal.lease, out);
    }
  };
