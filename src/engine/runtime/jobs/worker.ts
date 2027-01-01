// One worker per engine, unless it is off (a process that only serves calls), with two lanes: the jobs, and the index
// builds, so that a build, which may wait minutes for older snapshots, holds back no other job. All state is in the job
// row.
import type pg from 'pg';
import type { CallRecorder, Upkeep } from '../../versioning/call-context/index.ts';
import type { JobHandlers } from './types.ts';
import { pick, pickBuild } from './store/worker.ts';
import { attemptJob } from './attempt.ts';
import { IDLE, Lane } from './lane.ts';
import type { Steps } from './run-step.ts';

// `ready`: refused until the database is in this engine's formats.
export type WorkerOptions = { on: boolean; lease: number; ready(): Promise<void> };

export class Worker {
  private readonly steps: Steps;
  private readonly jobs: Lane;
  private readonly builds: Lane;
  private last = '0';
  private lastBuild = '0';
  private draftFirst = false;

  constructor(
    db: pg.Pool,
    handlers: JobHandlers,
    calls: { upkeep: Upkeep; rec?: CallRecorder },
    private readonly o: WorkerOptions,
  ) {
    this.steps = { db, handlers, ...calls };
    this.jobs = new Lane(() => this.nextJob(), o.on);
    this.builds = new Lane((stop) => this.nextBuild(stop), o.on);
  }

  // Ends the idle wait of both lanes at once.
  wake = () => {
    this.jobs.wake();
    this.builds.wake();
  };

  // Resolves when a turn in flight of either lane has ended, or after IDLE.
  nextTurn() {
    return new Promise<void>((r) => {
      this.jobs.onTurnEnd(r);
      this.builds.onTurnEnd(r);
      setTimeout(r, IDLE);
    });
  }

  // One step of the first job the pick offers: jobs of a branch run in order, so a long job of one branch does not hold
  // back the others; Draft jobs and upkeep take turns, so a revert a caller waits for is not queued behind every
  // branch's seal. False when there is none.
  private async nextJob(): Promise<boolean> {
    if (await this.refused()) {
      return false;
    }
    this.draftFirst = !this.draftFirst;
    const id = await this.attemptFirst(await pick(this.steps.db, this.last, this.draftFirst));
    this.last = id ?? this.last;
    return id !== undefined;
  }

  // One index build at a time: builds of other instances wait for the lease of the index name.
  private async nextBuild(stop: AbortSignal): Promise<boolean> {
    if (await this.refused()) {
      return false;
    }
    const id = await this.attemptFirst(await pickBuild(this.steps.db, this.lastBuild), stop);
    this.lastBuild = id ?? this.lastBuild;
    return id !== undefined;
  }

  private refused() {
    return this.o.ready().then(
      () => false,
      () => true,
    );
  }

  // The job of the first attempt that took one.
  private async attemptFirst(picked: { id: string }[], stop?: AbortSignal): Promise<string | undefined> {
    for (const { id } of picked) {
      if (await attemptJob(this.steps, String(id), this.o.lease, stop)) {
        return String(id);
      }
    }
    return undefined;
  }

  // Runs `fn` while both lanes are between turns.
  async hold(fn: () => Promise<void>) {
    await this.jobs.hold(() => this.builds.hold(fn));
  }

  // The job lane ends after its step; a build still running after `timeout` (default: the lease) is cancelled, and its
  // job left for any worker.
  async stop(timeout = this.o.lease) {
    await Promise.all([this.jobs.stop(), this.builds.stop(timeout)]);
  }
}
