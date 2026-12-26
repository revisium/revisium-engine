import type pg from 'pg';
import { transaction as plainTransaction } from '../../foundation/db/index.ts';
import { claim, refusedClaim } from './claim.ts';
import { touchLockedDrafts } from './drafts.ts';
import { recorded } from './record.ts';

// A read (`mode` set) is a plain transaction. A write is one of the running call: it may be the call's deciding one
// (its request id), and before its commit it touches the Drafts it locked and hands its facts to the recorder. A dry
// one is rolled back, its result returned.
export async function transaction<T>(
  db: pg.Pool,
  fn: (c: pg.PoolClient) => Promise<T>,
  mode = '',
  dry = false,
): Promise<T> {
  if (mode) {
    return plainTransaction(db, fn, mode, dry);
  }
  try {
    return await plainTransaction(db, (c) => writeOfCall(c, fn), mode, dry);
  } catch (e) {
    throw refusedClaim(e as pg.DatabaseError) ?? e;
  }
}

async function writeOfCall<T>(c: pg.PoolClient, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const out = await claim(c, () => fn(c));
  await touchLockedDrafts(c);
  await recorded(c);
  return out;
}
