import type { Q } from '../../foundation/db/index.ts';
import { renew, type Lease } from './store/leases.ts';

// `work` runs while every lease of `l`'s holder is renewed every quarter of its time. `q` is not the client `work` uses:
// a renewal must not wait for a statement of the work.
export async function whileRenewing<T>(q: Q, l: Lease, work: () => Promise<T>): Promise<T> {
  const stop = heartbeat(() => renew(q, l), l.ms / 4);
  try {
    return await work();
  } finally {
    stop();
  }
}

// Calls `beat` every `ms`, each call after the one before has ended, until the returned stop.
function heartbeat(beat: () => Promise<unknown>, ms: number) {
  let on = true;
  let timer: NodeJS.Timeout | undefined;
  const next = () => {
    if (on) {
      timer = setTimeout(
        () =>
          void beat()
            .catch(() => undefined)
            .finally(next),
        ms,
      );
    }
  };
  next();
  return () => {
    on = false;
    clearTimeout(timer);
  };
}
