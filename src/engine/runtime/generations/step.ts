import type { Q } from '../../foundation/db/index.ts';
import type { Job } from '../jobs/index.ts';
import type { Generation, Step } from './types.ts';

// Inside a job a context's point is its generation.
export function stepAt(g: Generation, q: Q, job: Job): Step {
  const ctx = g.parts.ctxOf(q, { branch: job.branch, rev: job.seq! }, { id: job.id, kind: job.kind, args: job.args });
  return { ctx, job, kind: g.kinds[job.kind], parts: g.parts };
}
