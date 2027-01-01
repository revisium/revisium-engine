import type { Q } from '../../foundation/db/index.ts';
import { EngineError } from '../../foundation/types/index.ts';
import { calls, type Running } from './context.ts';
import { insertRequest, storeResult, storedRequest } from './store/requests.ts';

// The first write transaction of a call with a request id is its deciding one: it claims the id, waiting on an attempt
// still running, and runs the body; or, the id stored, it skips the body and returns the stored result. Effect and
// result commit together, so a refused attempt stores nothing. A second write transaction of such a call is refused:
// a retry would replay only the first.
export async function claim<T>(c: Q, body: () => Promise<T>): Promise<T> {
  const k = calls.getStore();
  if (!k?.request) {
    return body();
  }
  claimOnce(k);
  if (!(await insertRequest(c, k))) {
    return replayed<T>(c, k);
  }
  const out = await body();
  await storeResult(c, k, out);
  return out;
}

function claimOnce(k: Running): void {
  if (k.claimed) {
    throw new EngineError('unsupported', `${k.key}: a second write transaction under request ${k.request}`);
  }
  k.claimed = true;
}

async function replayed<T>(c: Q, k: Running): Promise<T> {
  const stored = await storedRequest(c, k);
  if (stored.op !== k.key) {
    throw new EngineError('conflict', `request ${k.request} was used for another call`);
  }
  k.replayed = true;
  return (stored.result ?? undefined) as T;
}

// A request id claimed for a purged project: the call of an old handle.
export function refusedClaim(e: { code?: string; table?: string }): EngineError | undefined {
  if (e.code === '23503' && e.table === 'request') {
    return new EngineError('not_found', 'no such project');
  }
  return undefined;
}
