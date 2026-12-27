import { advance, type Group } from '../../../runtime/generations/index.ts';
import type { StepKind } from '../../../runtime/jobs/index.ts';
import { sealChunk, sealedUpTo, unsealed } from '../store/seal.ts';
import { ended, liveBranch, timeBoxed } from './runs.ts';

// The seal, queued by every commit: each version the branch wrote since the last seal, up to Head as the
// run first reads it, ends the version before it (`ended`, the readers' hint; no Draft path writes it); then the mark
// moves to that Head. Chunks for STEP_MS a step (a small commit: one step, both passes). A deleted branch ends it (a
// later commit's seal covers the rest).
export const seal: StepKind = {
  async step(q, job) {
    const branchGone = !(await liveBranch(q, job.branch));
    if (branchGone) {
      return ended(q, job);
    }

    job.plan ??= { passes: [], group: await unsealed(q, job.branch) };
    const g: Group = job.plan.group;
    const walked = await timeBoxed(async () => {
      const r = await sealChunk(q, job.branch, g);
      job.scanned += r.n;
      return !advance(g, r.cursor);
    });
    if (!walked) {
      return false;
    }

    await sealedUpTo(q, job.branch, g.hi);
    return ended(q, job);
  },
};
