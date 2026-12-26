// One loop per engine, unless it is off (a process that only serves calls). All state is in the job row.
import type pg from 'pg';
import type { CallRecorder, Upkeep } from '../../versioning/calls/index.ts';
import type { JobHandler } from './types.ts';
import { pick } from './store/worker.ts';
import { attemptJob } from './attempt.ts';
import type { Steps } from './step.ts';

const IDLE = 250;

// `ready`: refused until the database is in this engine's formats.
export type WorkerOptions = { on: boolean; lease: number; ready(): Promise<void> };

export class Worker {
  private readonly ticks = new Set<() => void>();
  private readonly steps: Steps;
  private readonly loop: Promise<void>;
  private stopped: boolean;
  private last = '0';
  private draftFirst = false;
  private gate: Promise<void> | null = null;
  private turn: Promise<boolean> = Promise.resolve(false);

  // Ends the idle wait between turns at once.
  wake = () => {};

  constructor(
    db: pg.Pool,
    handlers: Record<string, JobHandler>,
    calls: { upkeep: Upkeep; rec?: CallRecorder },
    private readonly o: WorkerOptions,
  ) {
    this.steps = { db, handlers, ...calls };
    this.stopped = !o.on;
    this.loop = this.run();
  }

  // The gate is tested last and the next turn started with no await between them: no turn starts once `hold` has
  // begun.
  private async run() {
    while (!this.stopped) {
      this.turn = this.work().catch(() => false);
      const busy = await this.turn;
      this.endTicks();
      if (!busy && !this.stopped) {
        await this.idle();
      }
      while (this.gate) {
        await this.gate;
      }
    }
  }

  private endTicks() {
    for (const t of this.ticks) {
      t();
    }
    this.ticks.clear();
  }

  private idle() {
    return new Promise<void>((r) => {
      const t = setTimeout(r, IDLE);
      this.wake = () => {
        clearTimeout(t);
        r();
      };
    });
  }

  // Resolves when the turn in flight has ended, or after IDLE.
  nextTurn() {
    return new Promise<void>((r) => (this.ticks.add(r), setTimeout(r, IDLE)));
  }

  // One step of the first job the pick offers: jobs of a branch run in order, so a long job of one branch does not hold
  // back the others; Draft jobs and upkeep take turns, so a revert a caller waits for is not queued behind every
  // branch's seal. False when there is none.
  private async work(): Promise<boolean> {
    const refused = await this.o.ready().catch(() => true);
    if (refused) {
      return false;
    }
    this.draftFirst = !this.draftFirst;
    for (const { id } of await pick(this.steps.db, this.last, this.draftFirst)) {
      if (await attemptJob(this.steps, String(id), this.o.lease)) {
        this.last = String(id);
        return true;
      }
    }
    return false;
  }

  // Runs `fn` while this engine's worker is between turns: the turn in flight, its after-commit work too, ends first;
  // the gate opens when `fn` has ended, failed or not.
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
