import type pg from 'pg';
import {
  EngineError,
  type JobsOptions,
  type Operation,
  type Pending,
  type Wait,
} from '../../foundation/types/index.ts';
import { type Scope, point } from '../../foundation/db/index.ts';
import { pending } from '../../versioning/call-context/index.ts';
import { readPage } from '../../foundation/types/index.ts';
import type { JobKind, Plan } from './types.ts';
import { KINDS } from './kinds.ts';
import { UNFINISHED } from './states.ts';
import { jobInfo } from './info.ts';
import { branchJobs, cancelJob, endOf, exists, kindOf, oneJob, type JobRow } from './store/views.ts';

// What a caller needs of the engine's worker: a wake-up, and the end of its turn in flight.
type Turns = { wake(): void; nextTurn(): Promise<void> };

type Tx = <T>(fn: (c: pg.PoolClient) => Promise<T>) => Promise<T>;

// The jobs of an engine: its pool, its worker, the request's transaction and the kinds.
type Jobs = { db: pg.Pool; worker: Turns; tx: Tx; kinds: Record<string, JobKind> };

// The jobs still building the indexes a save declared, from its plan.
type PendingBuildJobs = (plan: Plan) => Promise<string[]>;

const noJob = (id: string) => new EngineError('not_found', `no such job: ${id}`);

export function control(db: pg.Pool, worker: Turns, tx: Tx, kinds: Record<string, JobKind>) {
  const jobs: Jobs = { db, worker, tx, kinds };
  return {
    async wait(s: Scope, id: string) {
      await ended(jobs, s, id);
      return one(jobs, s, id);
    },
    // A call's job (none: it finished in the call) as its operation: at once with `wait: false`, else once it has ended.
    async operation(
      s: Scope,
      id: string | undefined,
      o: Wait,
      pendingBuildJobs?: PendingBuildJobs,
    ): Promise<Operation<any>> {
      const started = pending(id);
      if (!id) {
        return { ...started, done: true };
      }
      if (o.wait === false) {
        return { job: id, ...started, done: false };
      }
      const plan = await ended(jobs, s, id);
      const built = pendingBuildJobs ? await pendingBuildJobs(plan) : [];
      const { result } = await one(jobs, s, id);
      return endedOperation(id, [...(started.pending ?? []), ...built], result);
    },
    cancel: (s: Scope, id: string) => cancel(jobs, s, id),
    gone: (id: string) => gone(jobs, id),
    list: (s: Scope, branch: string, o: JobsOptions = {}) => list(jobs, s, branch, o),
    one: (s: Scope, id: string) => one(jobs, s, id),
  };
}

export type Work = ReturnType<typeof control>;

// Done returns its plan, failed throws its refusal, cancelled throws `cancelled`.
async function ended(jobs: Jobs, s: Scope, id: string): Promise<Plan> {
  jobs.worker.wake();
  for (;;) {
    const j = await endOf(jobs.db, s.project, id);
    if (!j) {
      throw noJob(id);
    }
    if (j.state === 'done') {
      return j.plan;
    }
    if (!UNFINISHED.includes(j.state)) {
      throw new EngineError(j.error.code, j.error.message, j.error.subjects ?? []);
    }
    await jobs.worker.nextTurn();
  }
}

function endedOperation(id: string, pendingJobs: string[], result: unknown): Operation {
  const started: Pending & { job: string } = { job: id };
  if (pendingJobs.length) {
    started.pending = pendingJobs;
  }
  const out: Operation = { ...started, done: true };
  if (result !== undefined) {
    out.result = result;
  }
  return out;
}

// Best effort: new ends at once; running, its rows are cleaned; past the switch it finishes. One transaction: a
// request's.
async function cancel(jobs: Jobs, s: Scope, id: string) {
  await jobs.tx(async (c) => {
    const k = await kindOf(c, s.project, id);
    if (!k) {
      throw noJob(id);
    }
    if (!KINDS[k.kind].cancellable) {
      throw new EngineError('unsupported', `job ${id} is a ${k.kind}: it cannot be cancelled`);
    }
    await cancelJob(c, s.project, id, { code: 'cancelled', message: `job ${id} was cancelled` });
  });
  jobs.worker.wake();
  return one(jobs, s, id);
}

// A job that removes its own row at the end (a purge): waited for by id alone, its branch hidden already.
async function gone(jobs: Jobs, id: string) {
  for (jobs.worker.wake(); await exists(jobs.db, id);) {
    await jobs.worker.nextTurn();
  }
}

// A branch's unfinished jobs (`finished`: its finished ones), oldest first, paged by id.
async function list(jobs: Jobs, s: Scope, branch: string, o: JobsOptions) {
  const b = (await point(jobs.db, s, { branch, at: 'draft' })).branch;
  const read = async (n: number) => infos(jobs, await branchJobs(jobs.db, b, o, n));
  return readPage(o.limit, read, (j) => j.job);
}

async function one(jobs: Jobs, s: Scope, id: string) {
  const [j] = await infos(jobs, await oneJob(jobs.db, s.project, id));
  if (!j) {
    throw noJob(id);
  }
  return j;
}

const infos = (jobs: Jobs, rows: JobRow[]) => Promise.all(rows.map((j) => jobInfo(jobs.db, jobs.kinds, j)));
