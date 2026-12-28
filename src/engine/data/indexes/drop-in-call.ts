import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { backendOf, cancelStatement, type Q } from '../../foundation/db/index.ts';
import { lostLease, whileHeld, withRenewer, type Lease } from '../../runtime/jobs/index.ts';
import { dropHeldOrphanIndex, holdingLease } from './store/physical.ts';
import { indexLease, orphanIndex } from './store/registry.ts';

// A call's drops: no worker renews its lease, so the call renews it on a client it takes before the first drop, waiting
// at most a quarter of the lease for it. A drop whose lease is lost is cancelled, and the call fails.
export async function dropOrphanIndexesInCall(db: pg.Pool, tables: string[], ms: number): Promise<void> {
  const lease: Lease = { holder: randomUUID(), ms };
  const c = await db.connect();
  try {
    await withRenewer(db, lease, 'the index drops', async ({ renewer }) =>
      dropEachHeld({ c, pid: await backendOf(c), renewer }, tables, lease),
    );
  } finally {
    c.release();
  }
}

// The client the drops run on, its backend (to cancel a drop), and the client that renews their lease.
type Clients = { c: pg.PoolClient; pid: number; renewer: Q };

async function dropEachHeld(clients: Clients, tables: string[], lease: Lease) {
  for (let name = await orphanIndex(clients.c, tables); name; name = await orphanIndex(clients.c, tables)) {
    await dropHeld(clients, name, lease);
  }
}

async function dropHeld({ c, pid, renewer }: Clients, name: string, lease: Lease) {
  const held = { name: indexLease(name), lease };
  const drop = async () => {
    if (!(await dropHeldOrphanIndex(c, name, lease))) {
      throw lostLease(held.name);
    }
  };
  await holdingLease(c, name, lease, () => whileHeld(renewer, held, drop, () => cancelStatement(renewer, pid)));
}
