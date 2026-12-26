// The callers' side of jobs: putting one on the queue (the worker, worker.ts, takes it), waiting for its end, cancelling
// it, and what `jobs` and `job` show.
import pg from 'pg';
import {
  EngineError,
  type JobInfo,
  type JobsOptions,
  type Operation,
  type Wait,
} from '../../foundation/types/types.ts';
import { KINDS, type Kind, type Plan } from './jobs.ts';
import type { Enqueue } from '../plugin-host/plugin.ts';
import type { Q, Scope } from '../../foundation/db/store.ts';
import { point } from '../../foundation/db/store/tx.ts';
import {
  UNFINISHED,
  branchJobs,
  cancelJob,
  endOf,
  exists,
  insertJob,
  kindOf,
  oneJob,
  pruneFinished,
  quietKeyed,
  tableNames,
} from './store/jobs.ts';
import { calls, noted, pending } from '../../versioning/calls/store/requests.ts';
import { building } from '../../data/indexes/store/indexes.ts';
import { readPage } from '../../foundation/kit/page.ts';

// A job of the branch, in the caller's transaction: it starts after that commits. A key that is still new is the same job.
// A keyed job is taken only after QUIET without another enqueue of its key (at most HOLD after the first), so a burst
// of changes folds into one job, and a burst while one runs folds into the one new job behind it. A new job that a
// worker is starting is left alone (it waits for this writer, so it covers this change): no lock cycle with the fence.
// The running call notes it (its `pending`, store/requests.ts).
export async function enqueue(q: Q, branch: number, e: Enqueue): Promise<string> {
  const made = await insertJob(q, branch, e);
  if (made) noted('job', () => ({ job: String(made.id), branch, jobKind: e.kind, phase: 'queued' }));
  const k = made ?? (await quietKeyed(q, branch, e.key));
  if (!k) return enqueue(q, branch, e); // the new job was taken meanwhile
  await pruneFinished(q, branch);
  calls.getStore()?.started.push(String(k.id));
  return String(k.id);
}

const noJob = (id: string) => new EngineError('not_found', `no such job: ${id}`);

// What a caller needs of the engine's worker (worker.ts): a wake-up, and the end of its turn in flight.
type Turns = { wake(): void; nextTurn(): Promise<void> };
type Tx = <T>(fn: (c: pg.PoolClient) => Promise<T>) => Promise<T>;

// The jobs API of an engine: its pool, its worker (woken by a caller who waits), the request's transaction and the kinds
// (a kind's `result`).
export function control(db: pg.Pool, worker: Turns, tx: Tx, kinds: Record<string, Kind>) {
  // Waits for a job's end: done returns its plan, failed throws its refusal, cancelled throws `cancelled`.
  async function ended(s: Scope, id: string): Promise<Plan> {
    worker.wake();
    for (;;) {
      const j = await endOf(db, s.project, id);
      if (!j) throw noJob(id);
      if (j.state === 'done') return j.plan;
      if (!UNFINISHED.includes(j.state)) throw new EngineError(j.error.code, j.error.message, j.error.subjects ?? []);
      await worker.nextTurn();
    }
  }
  // A call's job (none: it finished in the call) as its operation: at once with `wait: false`, else once it has ended.
  // `pending`: the other jobs the call started, and once a save has ended the builds of the tables it declared indexes
  // on (`declared`: their uids, from its plan).
  async function operation(
    s: Scope,
    id: string | undefined,
    o: Wait,
    declared?: (plan: Plan) => string[],
  ): Promise<Operation<any>> {
    const out = { ...(id ? { job: id } : {}), ...pending(id) };
    if (!id) return { ...out, done: true };
    if (o.wait === false) return { ...out, done: false };
    const plan = await ended(s, id);
    const all = [...(out.pending ?? []), ...(declared ? await building(db, declared(plan)) : [])];
    const { result } = await one(s, id);
    return { ...out, ...(all.length && { pending: all }), done: true, ...(result === undefined ? {} : { result }) };
  }

  // Best effort: new ends at once; running, its rows are cleaned. Past the switch it finishes (the Draft holds it: revert
  // instead), and the operation says so. A kind that is never cancellable (contract/jobs.ts) is refused. One transaction: a
  // request's.
  async function cancel(s: Scope, id: string) {
    await tx(async (c) => {
      const k = await kindOf(c, s.project, id);
      if (!k) throw noJob(id);
      if (!KINDS[k.kind].cancellable)
        throw new EngineError('unsupported', `job ${id} is a ${k.kind}: it cannot be cancelled`);
      await cancelJob(c, s.project, id, { code: 'cancelled', message: `job ${id} was cancelled` });
    });
    worker.wake();
    return one(s, id);
  }

  const info = async (rows: any[]): Promise<JobInfo[]> =>
    Promise.all(
      rows.map(async (j) => {
        const done = j.state === 'done';
        const result = done ? kinds[j.kind]?.result?.(j) : undefined;
        return {
          job: String(j.id),
          done,
          kind: j.kind,
          dry: j.dry,
          ...publicState(j),
          tables: await tableNames(db, j.branch, j.tables),
          progress: progress(j),
          ...(result === undefined ? {} : { result }),
          ...(j.error ? { error: { subjects: [], ...j.error } } : {}),
          ...(j.retry && UNFINISHED.includes(j.state) ? { retry: j.retry } : {}),
        };
      }),
    );
  async function one(s: Scope, id: string) {
    const [j] = await info(await oneJob(db, s.project, id));
    if (!j) throw noJob(id);
    return j;
  }

  return {
    wait: async (s: Scope, id: string) => (await ended(s, id), one(s, id)),
    operation,
    cancel,
    // A job that removes its own row at the end (a purge): waited for by id alone, its branch hidden already.
    async gone(id: string) {
      for (worker.wake(); await exists(db, id);) await worker.nextTurn();
    },
    // A branch's unfinished jobs (`finished`: its finished ones), oldest first, paged by id.
    async list(s: Scope, branch: string, o: JobsOptions = {}) {
      const b = (await point(db, s, { branch, at: 'draft' })).branch;
      const read = async (n: number) => info(await branchJobs(db, b, o, n));
      return readPage(o.limit, read, (j) => j.job);
    },
    one,
  };
}
export type Work = ReturnType<typeof control>;

// The stored state as the public one: queued, running (with the internal step as `phase`), or how it ended. A new
// job a worker has begun is running.
const PHASES: Record<string, JobInfo['phase']> = {
  new: 'start',
  run: 'scan',
  sweep: 'sweep',
  clean: 'clean',
  step: 'step',
};
function publicState(j: any): Pick<JobInfo, 'state' | 'phase'> {
  const phase = j.state !== 'new' || j.started ? PHASES[j.state] : undefined;
  if (phase) return { state: 'running', phase };
  return { state: j.state === 'new' ? 'queued' : j.state };
}

// Its passes, rows read, written and to replay; rows it expects to read (never below what it read) and, while it runs and
// has read some, the seconds left at its rate so far.
function progress(j: any): JobInfo['progress'] {
  const scanned = Number(j.scanned);
  const total = Math.max(Number(j.total), scanned);
  const running = UNFINISHED.includes(j.state) && scanned > 0 && !!j.elapsed;
  const passes = j.plan?.passes?.length ?? 0;
  return {
    pass: `${Math.min(j.pass + 1, passes)} of ${passes}`,
    scanned,
    applied: Number(j.applied),
    dirty: j.dirty,
    total,
    ...(running ? { eta: Math.round((total - scanned) / (scanned / j.elapsed!)) } : {}),
  };
}
