import type { Q } from '../../../foundation/db/index.ts';
import { dropJob, type Job } from '../../../runtime/jobs/index.ts';
import { inForce } from '../store/policy.ts';

const STEP_MS = 200; // a seal or sweep step runs chunks for about this long: one commit for many cheap chunks, a short turn

// The policy row of a run's branch while the branch is live (none: deleted, or purged).
export async function liveBranch(q: Q, branch: number) {
  const b = await inForce(q, branch);
  const live = b && !b.deleted;
  return live ? b : undefined;
}

// Chunks of one step, each returning whether the group is walked, until it is (true) or STEP_MS has passed (false).
export async function timeBoxed(chunk: () => Promise<boolean>): Promise<boolean> {
  const began = Date.now();
  const inTime = () => Date.now() - began < STEP_MS;
  while (inTime()) {
    if (await chunk()) {
      return true;
    }
  }

  return false;
}

// The run is over: an automatic one (a keyed job) removes its own job row.
export async function ended(q: Q, job: Job) {
  if (job.key) {
    await dropJob(q, job.id);
  }

  return true;
}
