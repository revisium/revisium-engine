import { Stopped } from './stop.ts';

// A loop of turns, one at a time, that waits IDLE after a turn that found nothing to do.
export const IDLE = 250;

// One turn: true when it did some work. `stop` aborts when the lane stops and the turn is to end at once.
export type Turn = (stop: AbortSignal) => Promise<boolean>;

export class Lane {
  private readonly ticks = new Set<() => void>();
  private readonly stopping = new AbortController();
  private readonly loop: Promise<void>;
  private stopped: boolean;
  private gate: Promise<void> | null = null;
  private turn: Promise<boolean> = Promise.resolve(false);

  // Ends the idle wait between turns at once.
  wake = () => {};

  constructor(
    private readonly work: Turn,
    on: boolean,
  ) {
    this.stopped = !on;
    this.loop = this.run();
  }

  // The gate is tested last and the next turn started with no await between them: no turn starts once `hold` has
  // begun.
  private async run() {
    while (!this.stopped) {
      this.turn = this.work(this.stopping.signal).catch(() => false);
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

  // `r` is called when the turn in flight has ended.
  onTurnEnd(r: () => void) {
    this.ticks.add(r);
  }

  // Runs `fn` while the lane is between turns: the turn in flight, its after-commit work too, ends first; the gate opens
  // when `fn` has ended, failed or not.
  async hold<T>(fn: () => Promise<T>): Promise<T> {
    const held = this.turn.then(fn);
    const reopened = held
      .catch(() => undefined)
      .then(() => {
        this.gate = null;
      });
    this.gate = reopened;
    return held;
  }

  // Ends after the turn in flight; with `ms`, a turn that is still running then is told to stop.
  async stop(ms?: number) {
    this.stopped = true;
    this.wake();
    if (ms === undefined) {
      await this.loop;
      return;
    }
    const late = setTimeout(() => this.stopping.abort(new Stopped()), ms);
    try {
      await this.loop;
    } finally {
      clearTimeout(late);
    }
  }
}
