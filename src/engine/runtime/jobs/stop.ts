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

const QUERY_CANCELED = '57014';

// `work` on `c`, ended by `stop`. Once it aborts, every statement on `c` is refused before it is sent, and the one in
// flight is cancelled; a statement that has not ended `ms` after the stop (a cancel not answered) loses the connection of
// `c`, which fails it and discards `c`. A failure the stop caused (a refused statement, the cancel, the closed
// connection) is `Stopped`; any other keeps its error.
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
  } catch (e) {
    throw ending.caused(e) ? new Stopped() : e;
  } finally {
    restore();
    await ending.settled();
  }
}

// The statement in flight cancelled once `stop` aborts, and the connection closed if it has not ended `ms` later.
// `caused` tells a failure that came of it; `settled` ends the watch once the work has ended and waits for a cancel in
// flight, so `c` goes back to its pool only after it.
function endOnStop(c: pg.PoolClient, stop: AbortSignal, ms: number) {
  let cancel: Promise<void> | undefined;
  let late: NodeJS.Timeout | undefined;
  let closed = false;
  const onStop = () => {
    cancel = cancelStatement(c, ms);
    late = setTimeout(() => {
      closed = true;
      closeConnection(c);
    }, ms);
  };
  stop.addEventListener('abort', onStop, { once: true });
  return {
    caused: (e: unknown) =>
      e instanceof Stopped || closed || (cancel !== undefined && (e as { code?: string })?.code === QUERY_CANCELED),
    async settled() {
      stop.removeEventListener('abort', onStop);
      clearTimeout(late);
      await cancel;
    },
  };
}
