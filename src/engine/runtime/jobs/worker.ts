// The worker: one loop per engine, unless it is off (a process that only serves calls). All state is in the job
// row: a worker takes a job with a lease (store/jobs.ts; it lapses when the process dies) and runs one step per transaction.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { EngineError } from '../../foundation/types/types.ts';
import type { IndexJob, Job, Kind } from './jobs.ts';
import { begin, commit, freshStatistics, rollback } from '../../foundation/db/index.ts';
import { calls, recorded, type Running, type Upkeep } from '../../versioning/calls/index.ts';
import { UNFINISHED, TRIES, claimJob, clearTries, failJob, pick, stateOf, takeJob, unflushed } from './store/jobs.ts';
import { release, renew, type Lease } from './store/leases.ts';
import { generation, type GenerationStep, type Path } from '../generations/generation.ts';
import { stepped } from './steps.ts';

const IDLE = 250;
const LOCK_TIMEOUT = '55P03';
const LAPSED = new Error('the lease lapsed: another attempt holds the job'); // the step rolls back

export class Worker {
  private readonly ticks = new Set<() => void>();
  private readonly states: Record<string, GenerationStep>;
  private readonly loop: Promise<void>;
  private stopped: boolean;
  private last = '0';
  private draftFirst = false;
  private gate: Promise<void> | null = null;
  private turn: Promise<boolean> = Promise.resolve(false);
  // Ends the idle wait between turns at once.
  wake = () => {};

  constructor(
    private readonly db: pg.Pool,
    private readonly kinds: Record<string, Kind>,
    private readonly runIndexJob: IndexJob,
    parts: Path,
    on: boolean,
    private readonly lease: number,
    private readonly ready: () => Promise<void>, // refused until the database is in this engine's formats
    private readonly upkeep: Upkeep,
    private readonly rec?: Running['rec'],
  ) {
    this.states = generation(db, parts, kinds);
    this.stopped = !on;
    this.loop = this.run();
  }

  // The gate (`hold`) is tested last and the next turn started with no await between them: no turn starts once `hold` has begun.
  private async run() {
    while (!this.stopped) {
      this.turn = this.work().catch(() => false);
      const busy = await this.turn;
      for (const t of this.ticks) t();
      this.ticks.clear();
      const idle = !busy && !this.stopped;
      if (idle)
        await new Promise<void>((r) => {
          const t = setTimeout(r, IDLE);
          this.wake = () => {
            clearTimeout(t);
            r();
          };
        });
      while (this.gate) await this.gate;
    }
  }

  // Resolves when the turn in flight has ended, or after IDLE.
  nextTurn() {
    return new Promise<void>((r) => (this.ticks.add(r), setTimeout(r, IDLE)));
  }

  // One step of the first job the pick offers (jobs of a branch run in order, so a long job of one branch does not hold back the
  // others; Draft jobs and upkeep take turns, so a revert a caller waits for is not queued behind every branch's seal);
  // false when there is none.
  private async work(): Promise<boolean> {
    const refused = await this.ready().catch(() => true); // the engine's stamps (api/owners.ts)
    if (refused) return false;
    this.draftFirst = !this.draftFirst;
    for (const { id } of await pick(this.db, this.last, this.draftFirst))
      if (await this.attempt(String(id))) {
        this.last = String(id);
        return true;
      }
    return false;
  }

  // One attempt at a time per job: its lease (store/leases.ts), renewed by a heartbeat until the attempt ends. A try is
  // charged with the lease, before the step, so a step that kills the process counts too (a server crash may lose the
  // charge: it does not wait for the flush); a step that commits clears them.
  private async attempt(id: string): Promise<boolean> {
    const l: Lease = { holder: randomUUID(), ms: this.lease };
    if (!(await claimJob(this.db, id, l))) return false;
    const stop = heartbeat(() => renew(this.db, l), l.ms / 4);
    try {
      const c = await this.db.connect();
      try {
        await this.step(c, id, l).catch(async (e) => {
          await rollback(c);
          if (e !== LAPSED) await failed(this.db, id, e);
        });
      } finally {
        c.release();
      }
      return true;
    } finally {
      stop();
      await release(this.db, `job:${id}`, l).catch(() => undefined);
    }
  }

  private async step(c: pg.PoolClient, id: string, l: Lease) {
    const kinds = this.kinds;
    const t = await begin(c);
    const job = await takeJob(c, id);
    const unfinished = job && UNFINISHED.includes(job.state);
    Object.assign(job ?? {}, { scanned: Number(job?.scanned), applied: Number(job?.applied) }); // bigint arrives as text
    const triedOut = unfinished && job.tries > TRIES && ['new', 'run'].includes(job.state) && !kinds[job.kind]?.step;
    if (triedOut) throw new Error(`step failed ${TRIES} times at pass ${job.pass}, after ${job.cursor}`);
    // Each attempt in a context of its own (its facts go with it when it rolls back); a dry job has no recorder.
    const rec = job?.dry || job?.args.dry ? undefined : this.rec;
    const k: Running = { op: job?.kind, args: [], job: id, locked: [], started: [], upkeep: this.upkeep, rec };
    const next = unfinished ? await calls.run(k, () => this.stepOf(c, job, l)) : undefined;
    const big = (await t.big()) && !kinds[job?.kind]?.step; // a step kind's time-boxed steps leave statistics to autovacuum
    await commitStep(c, id, l, k);
    if (big) await freshStatistics(this.db);
    await next?.();
  }

  // A job's step by its kind: an index build (after the commit), a step kind's call, or its generation's state.
  private async stepOf(c: pg.PoolClient, job: Job, l: Lease) {
    if (job.kind === 'index') return () => this.runIndexJob(c, job, l);
    if (this.kinds[job.kind]?.step) return stepped(this.kinds[job.kind], c, job);
    return this.states[job.state](c, job);
  }

  // Runs `fn` while this engine's worker is between turns: the gate closes, the turn in flight (its after-commit work too)
  // ends first; the gate opens when `fn` has ended, failed or not.
  async hold(fn: () => Promise<void>) {
    const held = this.turn.then(fn);
    const reopened = held
      .catch(() => undefined)
      .then(() => {
        this.gate = null;
      });
    this.gate = reopened;
    await held;
  }

  async stop() {
    this.stopped = true;
    this.wake();
    await this.loop;
  }
}

// A step commits only while its attempt holds the lease, renewed here (the step may have outlasted it). A step that
// leaves its job unfinished commits without waiting for the flush: its rows and its cursor are in the same transaction,
// so a server crash loses only a tail of such steps, redone from the cursor before them; any later synchronous commit
// makes them durable. The step that ends the job waits, so a caller told it is done keeps it.
async function commitStep(c: pg.PoolClient, id: string, l: Lease, k: Running) {
  if (!(await renew(c, l)).includes(`job:${id}`)) throw LAPSED;
  await recorded(c, k);
  const j = await stateOf(c, id);
  const endsJob = !j || !UNFINISHED.includes(j.state);
  if (!endsJob) await unflushed(c);
  await commit(c);
}

// A refusal fails the job (it cleans its rows); a lock wait that timed out is retried; anything else is retried with
// back-off (capped), and fails the job after TRIES. Once switched, a job is never failed: its rows are the Draft; a step
// kind never. The job shows the failed tries and the last error while it is retried.
async function failed(db: pg.Pool, id: string, e: any) {
  const error = {
    code: e instanceof EngineError ? e.code : 'internal',
    message: String(e?.message ?? e),
    subjects: e?.subjects ?? [],
  };
  if (e?.code === LOCK_TIMEOUT) await clearTries(db, id);
  else await failJob(db, id, error, e instanceof EngineError);
}

// Calls `beat` every `ms` (each call after the one before has ended) until the returned stop.
function heartbeat(beat: () => Promise<unknown>, ms: number) {
  let on = true;
  let timer: NodeJS.Timeout | undefined;
  const next = () => {
    if (on)
      timer = setTimeout(
        () =>
          void beat()
            .catch(() => undefined)
            .finally(next),
        ms,
      );
  };
  next();
  return () => {
    on = false;
    clearTimeout(timer);
  };
}
