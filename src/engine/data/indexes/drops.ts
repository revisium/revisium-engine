import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { withRenewer, type Lease, type Renewal } from '../../runtime/jobs/index.ts';
import { holdingIndexName, indexClient, type IndexClient } from './held.ts';
import { dropHeldOrphanIndex } from './store/physical.ts';
import { orphanIndex } from './store/registry.ts';

// Each index of `tables` that no catalog version is left of, dropped on `c` outside a transaction.
export async function dropOrphanIndexes(c: pg.PoolClient, renewal: Renewal, tables: string[]): Promise<void> {
  const on = await indexClient(c);
  for (let name = await orphanIndex(c, tables); name; name = await orphanIndex(c, tables)) {
    await dropHeld(on, renewal, name);
  }
}

export async function dropOrphanIndex(c: pg.PoolClient, renewal: Renewal, name: string): Promise<void> {
  await dropHeld(await indexClient(c), renewal, name);
}

// A call's drops: no worker renews its lease, so the call renews it on a client it takes before the first drop.
export async function dropOrphanIndexesInCall(db: pg.Pool, tables: string[], ms: number): Promise<void> {
  const lease: Lease = { holder: randomUUID(), ms };
  const c = await db.connect();
  try {
    await withRenewer(db, lease, 'the index drops', (renewal) => dropOrphanIndexes(c, renewal, tables));
  } finally {
    c.release();
  }
}

async function dropHeld(on: IndexClient, renewal: Renewal, name: string) {
  await holdingIndexName(on, renewal, name, () => dropHeldOrphanIndex(on.c, name, renewal.lease));
}
