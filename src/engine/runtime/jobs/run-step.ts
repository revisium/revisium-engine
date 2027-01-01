import type pg from 'pg';
import { alone, begin, commit, freshStatistics } from '../../foundation/db/index.ts';
import { calls, recorded, type CallRecorder, type Running, type Upkeep } from '../../versioning/call-context/index.ts';
import type { Job, JobHandlers } from './types.ts';
import { isStepKind, type KindName } from './kinds.ts';
import { TRIES, UNFINISHED } from './states.ts';
import { stateOf, takeJob, unflushed } from './store/worker.ts';
import { renew, type Lease } from './store/leases.ts';
import type { Renewal } from './renewal.ts';

// What a step stands on: the worker's pool, the handler of each kind, and what every call of the engine gets.
export type Steps = { db: pg.Pool; handlers: JobHandlers; upkeep: Upkeep; rec?: CallRecorder };

// The step rolls back.
export const LAPSED = new Error('the lease lapsed: another attempt holds the job');

// Each step in a call context of its own: its facts go with it when it rolls back. A step kind's time-boxed steps
// leave statistics to autovacuum.
export async function stepJob(steps: Steps, c: pg.PoolClient, id: string, renewal: Renewal): Promise<void> {
  const t = await begin(c);
  const job = await takeJob(c, id);
  const call = callOf(steps, id, job);
  const afterCommit = isUnfinished(job) ? await calls.run(call, () => handle(steps, c, job, renewal)) : undefined;
  const big = (await t.big()) && !isStepKind(job?.kind);
  await commitStep(c, id, renewal.lease, call);
  if (big) {
    await alone(c, () => freshStatistics(c));
  }
  await afterCommit?.();
}

const isUnfinished = (job: Job | undefined): job is Job => !!job && UNFINISHED.includes(job.state);

// A dry job has no recorder.
function callOf(steps: Steps, id: string, job: Job): Running {
  const dry = job?.dry || job?.args.dry;
  const rec = dry ? undefined : steps.rec;
  return { op: job?.kind, args: [], job: id, locked: [], started: [], upkeep: steps.upkeep, rec };
}

function handle(steps: Steps, c: pg.PoolClient, job: Job, renewal: Renewal) {
  const triedOut = job.tries > TRIES && ['new', 'run'].includes(job.state) && !isStepKind(job.kind);
  if (triedOut) {
    throw new Error(`step failed ${TRIES} times at pass ${job.pass}, after ${job.cursor}`);
  }
  return handlerOf(steps.handlers, job.kind)(c, job, renewal);
}

function handlerOf(handlers: JobHandlers, kind: string) {
  if (Object.hasOwn(handlers.byKind, kind)) {
    return handlers.byKind[kind as KindName];
  }
  return handlers.unregistered;
}

// A step commits only while its attempt holds the lease, renewed here: the step may have outlasted it. A step that
// leaves its job unfinished commits without waiting for the flush; the step that ends the job waits, so a caller told
// it is done keeps it.
async function commitStep(c: pg.PoolClient, id: string, l: Lease, call: Running) {
  if (!(await renew(c, l)).includes(`job:${id}`)) {
    throw LAPSED;
  }
  await recorded(c, call);
  const j = await stateOf(c, id);
  const endsJob = !j || !UNFINISHED.includes(j.state);
  if (!endsJob) {
    await unflushed(c);
  }
  await commit(c);
}
