import type pg from 'pg';
import { saveJob, type Job, type Pass } from '../jobs/index.ts';
import type { Generation, Step } from './types.ts';
import { stepAt } from './step.ts';
import { derive, transform } from './passes.ts';
import { drain } from './replay.ts';
import { approachSwitch } from './switch.ts';
import { JOB_CHUNK } from './store/chunks.ts';
import { keepTimes } from './store/fold.ts';

// The passes in order, then replays until few rows are left, then the switch.
export async function advance(g: Generation, c: pg.PoolClient, job: Job) {
  const s = stepAt(g, c, job);
  s.kind.checkPlan?.(job);
  const pass = job.plan.passes[job.pass];
  if (s.kind.keep?.(job)) {
    await keepTimes(c);
  }
  if (pass) {
    await scan(s, pass);
  } else {
    await approachSwitch(s);
  }
  await saveJob(c, job);
}

async function scan(s: Step, pass: Pass) {
  const { job, kind } = s;
  const last = await passStep(s, pass);
  Object.assign(job, last === null ? { pass: job.pass + 1, cursor: null } : { cursor: last });
  const transformsDone = pass.step === 'transform' && job.plan.passes[job.pass]?.step !== 'transform';
  if (transformsDone) {
    kind.transformed?.(job);
  }
}

// One page of a pass: the next cursor, null when it is done.
async function passStep(s: Step, pass: Pass) {
  const own = s.kind.steps?.[pass.step];
  if (own) {
    return own(s.ctx, s.job, pass);
  }
  if (pass.step === 'transform') {
    return transform(s, pass);
  }
  if (pass.step === 'drain') {
    return (await drain(s, JOB_CHUNK, true)) ? 'more' : null;
  }
  return derive(s, pass);
}
