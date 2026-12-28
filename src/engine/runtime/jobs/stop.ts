import type pg from 'pg';
import { cancelStatement, closeConnection, refusedOnceAborted } from '../../foundation/db/index.ts';

// The reason a lane stops a turn still running: the engine closes.
export class Stopped extends Error {
  constructor() {
    super('the engine closes');
  }
}

// A signal that never aborts: an attempt that close() waits for to its end.
export const NEVER = new AbortController().signal;

// `work` on `c`, ended by `stop`. Once it aborts, every statement on `c` is refused before it is sent, and the one in
// flight is cancelled; a statement that has not ended `ms` after the stop (a cancel not answered) loses the connection of
// `c`, which fails it and discards `c`.
export async function stoppable<T>(
  c: pg.PoolClient,
  stop: AbortSignal,
  ms: number,
  work: () => Promise<T>,
): Promise<T> {
  if (stop === NEVER) {
    return work();
  }
  const restore = refusedOnceAborted(c, stop, () => new Stopped());
  const ending = endOnStop(c, stop, ms);
  try {
    return await work();
  } finally {
    restore();
    await ending.settled();
  }
}

// The statement in flight cancelled once `stop` aborts, and the connection closed if it has not ended `ms` later.
// `settled` ends the watch once the work has ended and waits for a cancel in flight, so `c` goes back to its pool only
// after it.
function endOnStop(c: pg.PoolClient, stop: AbortSignal, ms: number) {
  let cancel: Promise<void> | undefined;
  let late: NodeJS.Timeout | undefined;
  const onStop = () => {
    cancel = cancelStatement(c, ms);
    late = setTimeout(() => closeConnection(c), ms);
  };
  stop.addEventListener('abort', onStop, { once: true });
  return {
    async settled() {
      stop.removeEventListener('abort', onStop);
      clearTimeout(late);
      await cancel;
    },
  };
}
