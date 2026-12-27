import { lockProject, type Q } from '../../../foundation/db/index.ts';
import { advance, type Group } from '../../../runtime/generations/index.ts';
import type { Job, StepKind } from '../../../runtime/jobs/index.ts';
import { fence } from '../../../versioning/branches/index.ts';
import { keep } from '../store/keep.ts';
import { inForce } from '../store/policy.ts';
import { forget, sweep } from '../store/squash.ts';
import { ended, liveBranch, timeBoxed } from './runs.ts';

const CHUNK = 1000;

// A squash run: the keep rule evaluated outside any lock; under the project lock and the
// branch row, up to CHUNK unkept revisions rechecked and removed; then the sweep, group by group, two passes each; a
// backlog takes more rounds. A changed policy or a deleted branch ends it. An automatic run removes its own job row.
export const squash: StepKind = {
  async step(q, job) {
    job.plan ??= { passes: [] };
    const g: Group | undefined = job.plan.groups?.[0];
    const b = await liveBranch(q, job.branch);
    if (!b) {
      return ended(q, job); // its purge may be running
    }

    if (g) {
      return sweepGroup(q, job, g);
    }

    return decide(q, job, b.project);
  },
  result: (job) => ({ removed: job.plan?.removed ?? [] }), // the revisions it removed, oldest first (SquashResult)
};

async function sweepGroup(q: Q, job: Job, g: Group): Promise<false> {
  const walked = await timeBoxed(async () => {
    const r = await sweep(q, job.branch, g);
    Object.assign(job, { scanned: job.scanned + r.n, applied: job.applied + r.deleted });
    return !advance(g, r.cursor);
  });
  if (walked) {
    job.plan.groups.shift();
  }

  return false;
}

async function decide(q: Q, job: Job, project: number) {
  const p = job.plan;
  const was = await policyOf(q, job);
  const finished = (p.groups && !p.more) || !was;
  if (finished) {
    return ended(q, job);
  }

  const unkept = (await keep(q, job.branch, was, job.args.before)).filter((r) => !r.keep.length).map((r) => r.rev);
  if (!unkept.length) {
    return ended(q, job);
  }

  await lockProject(q, project);
  await fence(q, job.branch, '1s');
  if (await changedMeanwhile(q, job, was)) {
    return ended(q, job);
  }

  const { removed, groups } = await forget(q, job.branch, unkept.slice(0, CHUNK), job.args.before);
  Object.assign(p, { groups, removed: [...(p.removed ?? []), ...removed], more: unkept.length > CHUNK });
  return false;
}

const policyOf = async (q: Q, job: Job) => job.args.policy ?? (await inForce(q, job.branch))?.policy;

async function changedMeanwhile(q: Q, job: Job, was: unknown) {
  if (JSON.stringify(await policyOf(q, job)) !== JSON.stringify(was)) {
    return true;
  }

  return (await inForce(q, job.branch))!.deleted;
}
