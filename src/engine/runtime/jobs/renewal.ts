import type { Q } from '../../foundation/db/index.ts';
import { renew, type Lease } from './store/leases.ts';

export const lostLease = (name: string) => new Error(`the lease ${name} was lost`);

// One name of a lease: the hold `whileHeld` keeps.
export type Held = { name: string; lease: Lease };

// `work` runs while every lease of `l`'s holder is renewed every quarter of its time. `q` is not the client `work` uses:
// a renewal must not wait for a statement of the work. A failed renewal is tried again at the next beat.
export async function whileRenewing<T>(q: Q, l: Lease, work: () => Promise<T>): Promise<T> {
  const stop = heartbeat(() => renew(q, l), l.ms / 4);
  try {
    return await work();
  } finally {
    void stop();
  }
}

// `work` runs while `held` is renewed every quarter of its time on `renewer`, a client of its own. A renewal that fails,
// or finds the name with another holder, ends the hold: `interrupt` stops the work, and once the work and the renewal
// have settled, the hold fails with that reason.
export async function whileHeld<T>(
  renewer: Q,
  held: Held,
  work: () => Promise<T>,
  interrupt: () => Promise<void>,
): Promise<T> {
  let lost: unknown;
  const stop = heartbeat(async () => {
    lost ??= await lossOf(renewer, held);
    if (lost !== undefined) {
      await interrupt().catch(() => undefined);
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
