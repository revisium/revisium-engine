import type pg from 'pg';
import { clientWithin, type Q } from '../../foundation/db/index.ts';
import { renew, type Lease } from './store/leases.ts';

export const lostLease = (name: string) => new Error(`the lease ${name} was lost`);

// One name of a lease: the hold `whileHeld` keeps.
export type Held = { name: string; lease: Lease };

// A lease and the client of its own that renews it; `lost` aborts once the work it serves has lost what it holds (a job
// attempt's lease); `stop` aborts when the engine closes and the work is to end at once, its statement cancelled.
export type Renewal = { lease: Lease; renewer: Q; lost: AbortSignal; stop: AbortSignal };

// A signal that never aborts: work that close() waits for to its end.
export const NEVER = new AbortController().signal;

// `work` gets a client for the lease's renewals, taken within a quarter of the lease; with none it does not run. `of`
// names the work in that refusal.
export async function withRenewer<T>(
  db: pg.Pool,
  lease: Lease,
  of: string,
  work: (renewal: Renewal) => Promise<T>,
): Promise<T> {
  const renewer = await clientWithin(db, lease.ms / 4);
  if (!renewer) {
    throw new Error(`no connection for the lease renewal of ${of} within ${lease.ms / 4} ms`);
  }
  try {
    const out = await work({ lease, renewer, lost: NEVER, stop: NEVER });
    renewer.release();
    return out;
  } catch (e) {
    renewer.release(true); // a renewal may have failed on it
    throw e;
  }
}

// `work` runs while `held` is renewed every quarter of its time on `renewer`, a client of its own. A renewal that fails,
// or finds the name with another holder, ends the hold: `interrupt` stops the work, and once the work and the renewal
// have settled, the hold fails with that reason.
export async function whileHeld<T>(
  renewer: Q,
  held: Held,
  work: () => Promise<T>,
  interrupt: (reason: unknown) => Promise<void>,
): Promise<T> {
  let lost: unknown;
  const stop = heartbeat(async () => {
    lost ??= await lossOf(renewer, held);
    if (lost !== undefined) {
      await interrupt(lost).catch(() => undefined);
    }
  }, held.lease.ms / 4);
  let out: T;
  try {
    out = await work();
  } catch (e) {
    await stop();
    throw lost ?? e;
  }
  await stop();
  if (lost !== undefined) {
    throw lost;
  }
  return out;
}

// Why the hold is lost: the renewal's error, or the name with another holder; undefined while it holds.
async function lossOf(renewer: Q, { name, lease }: Held): Promise<unknown> {
  try {
    if ((await renew(renewer, lease)).includes(name)) {
      return undefined;
    }
    return lostLease(name);
  } catch (e) {
    return e;
  }
}

// Calls `beat` every `ms`, each call after the one before has ended, until the returned stop, which resolves once a
// beat in flight has ended.
function heartbeat(beat: () => Promise<unknown>, ms: number): () => Promise<unknown> {
  let on = true;
  let timer: NodeJS.Timeout | undefined;
  let beating: Promise<unknown> = Promise.resolve();
  const next = () => {
    if (on) {
      timer = setTimeout(() => {
        beating = beat()
          .catch(() => undefined)
          .finally(next);
      }, ms);
    }
  };
  next();
  return () => {
    on = false;
    clearTimeout(timer);
    return beating;
  };
}
