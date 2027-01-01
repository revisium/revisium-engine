import { noted } from '../../versioning/call-context/index.ts';
import { LONG, SHORT, fence, switchDraft } from '../../versioning/branches/index.ts';
import type { Job } from '../jobs/index.ts';
import type { Step } from './types.ts';
import { drain } from './replay.ts';
import { JOB_CHUNK } from './store/chunks.ts';
import { dirtyCount } from './store/dirty.ts';
import { foldDown } from './store/fold.ts';

// Rows left to replay under the fence; the larger bound after DRAINS stalled replays.
const SWITCH_AT = 200;
const SWITCH_MAX = 5000;
const DRAINS = 20;

const converging = (job: Job) => (job.plan.drains ?? 0) < DRAINS;

export async function approachSwitch(s: Step) {
  const bound = converging(s.job) ? SWITCH_AT : SWITCH_MAX;
  if ((await dirtyCount(s.ctx.q, s.job.id)) > bound) {
    await replayChunk(s);
  } else {
    await cutover(s);
  }
}

// A replay that leaves no fewer rows waiting than the one before is a stall: writers outpace it.
async function replayChunk(s: Step) {
  const { ctx, job } = s;
  await drain(s, JOB_CHUNK, false);
  const left = await dirtyCount(ctx.q, job.id);
  const stalled = left >= (job.plan.left ?? Infinity);
  Object.assign(job.plan, { left, drains: (job.plan.drains ?? 0) + (stalled ? 1 : 0) });
}

// Under the fence: the last rows replayed, then the Draft is G, or (a small job in a larger Draft) G's rows fold down
// into D at once. A preview stops here and cleans up; `args.dry` is a strict dry run, its refusals as a real one's.
async function cutover(s: Step) {
  const { ctx, job, kind } = s;
  await fence(ctx.q, job.branch, converging(job) ? SHORT : LONG);
  while (await drain(s, JOB_CHUNK, true)) {}
  if (job.dry || job.args.dry) {
    job.state = 'clean';
    return;
  }
  // Before a down-fold: it finds its rows at G.
  await kind.switched?.(ctx.q, job);
  for (const owner of s.parts.storages) {
    await owner.switched?.(ctx.q, job);
  }
  job.plan.folded = await foldDown(ctx.q, job);
  if (!job.plan.folded) {
    await switchDraft(ctx.q, job.branch, job.base, job.seq!);
  }
  noted('job', () => ({ job: job.id, branch: job.branch, jobKind: job.kind, phase: 'visible' }));
  job.state = 'sweep';
}
