import type pg from 'pg';
import type { At } from '../types/index.ts';
import { refusal } from './pg-errors.ts';
import { point } from './store/point.ts';
import { begin, commit, rollback } from './store/statements.ts';
import { freshStatistics } from './store/statistics.ts';
import type { Point, Q, Scope, Stored } from './types.ts';

export const SNAPSHOT = 'isolation level repeatable read read only';

// Compare replays migration steps, which create pg_temp functions: a snapshot that may write them.
export const SNAPSHOT_FNS = 'isolation level repeatable read';

// The catalog of a point, read once per transaction and shared by its reads until the transaction writes a catalog row.
export const catalogs = new WeakMap<Q, Map<string, Promise<Stored[]>>>();

export async function transaction<T>(
  db: pg.Pool,
  fn: (c: pg.PoolClient) => Promise<T>,
  mode = '',
  dry = false,
): Promise<T> {
  const c = await db.connect();
  catalogs.set(c, new Map());
  try {
    const t = await begin(c, mode);
    const out = await fn(c);
    const big = !mode && (await t.big());
    await (dry ? rollback(c) : commit(c));
    if (big) {
      // The first page read after a big write is planned on its rows.
      await freshStatistics(db);
    }
    return out;
  } catch (e) {
    await rollback(c);
    throw refusal(e as pg.DatabaseError) ?? e;
  } finally {
    catalogs.delete(c);
    c.release();
  }
}

export const snapshot = <T>(db: pg.Pool, s: Scope, at: At, fn: (q: Q, p: Point) => Promise<T>) =>
  transaction(db, async (c) => fn(c, await point(c, s, at)), SNAPSHOT);
