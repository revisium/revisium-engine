import type pg from 'pg';
import { transaction } from '../../foundation/db/index.ts';
import { claim, refusedClaim } from './claim.ts';
import { touchLockedDrafts } from './draft-version.ts';
import { recorded } from './flush-facts.ts';

// A write transaction of the running call: it may be the call's deciding one (its request id), and before its commit
// it touches the Drafts it locked and hands its facts to the recorder. A dry one is rolled back, its result returned.
export async function writeTransaction<T>(
  db: pg.Pool,
  body: (c: pg.PoolClient) => Promise<T>,
  dry = false,
): Promise<T> {
  try {
    return await transaction(db, (c) => writeOfCall(c, body), '', dry);
  } catch (e) {
    throw refusedClaim(e as pg.DatabaseError) ?? e;
  }
}

async function writeOfCall<T>(c: pg.PoolClient, body: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const out = await claim(c, () => body(c));
  await touchLockedDrafts(c);
  await recorded(c);
  return out;
}
