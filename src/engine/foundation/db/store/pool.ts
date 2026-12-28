import pg from 'pg';
import { beginPlain, commit, rollback } from './statements.ts';

// A statement sent to the pool itself runs in a transaction of its own, with the settings.
export function pool(url: string): pg.Pool {
  const db = new pg.Pool({ connectionString: url });
  ignoreTerminatedBackends(db);
  return Object.assign(db, {
    query: (s: string | pg.QueryConfig, values?: unknown[]) => alone(db, s, values),
  }) as pg.Pool;
}

// A terminated backend fails the call that uses it, never the process.
function ignoreTerminatedBackends(db: pg.Pool): void {
  db.on('error', () => undefined).on('connect', (c) => c.on('error', () => undefined));
}

async function alone(db: pg.Pool, s: string | pg.QueryConfig, values?: unknown[]) {
  const c = await db.connect();
  try {
    await beginPlain(c);
    const out = await c.query(s, values);
    await commit(c);
    return out;
  } catch (e) {
    await rollback(c).catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

// A client within `ms`, or none. pg-pool bounds the wait for a client only for the whole pool
// (`connectionTimeoutMillis`); this bounds one wait. A client that comes after it goes back to the pool.
export async function clientWithin(db: pg.Pool, ms: number): Promise<pg.PoolClient | undefined> {
  const connecting = db.connect();
  const c = await Promise.race([connecting, after(ms)]);
  if (!c) {
    void connecting.then(
      (late) => late.release(),
      () => undefined,
    );
  }
  return c;
}

const after = (ms: number) => new Promise<undefined>((resolve) => setTimeout(resolve, ms, undefined).unref());
