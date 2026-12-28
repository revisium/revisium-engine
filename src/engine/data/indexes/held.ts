import type pg from 'pg';
import { cancelStatement } from '../../foundation/db/index.ts';
import { lostLease, release, take, whileHeld, type Renewal } from '../../runtime/jobs/index.ts';
import { indexLease } from './store/registry.ts';

const POLL_MS = 50;

// `work` is false when what it wrote found the lease with another holder.
async function refusedWhenLost(name: string, work: () => Promise<boolean>) {
  if (!(await work())) {
    throw lostLease(name);
  }
}

// Builders and drops of one index name take turns under its lease, held by `whileHeld` on the renewal's client: a hold
// that is lost cancels the statement of `work` and fails, and so does a write of `work` that finds it lost. The lease is
// polled, never waited for in a statement: a waiting statement holds a snapshot, and the holder's `create index
// concurrently` waits for every snapshot, so the two would deadlock. The poll ends once the renewal's work is lost.
export async function holdingIndexName(
  c: pg.PoolClient,
  renewal: Renewal,
  index: string,
  work: () => Promise<boolean>,
): Promise<void> {
  const { lease, renewer } = renewal;
  const name = indexLease(index);
  while (!(await take(c, name, lease))) {
    renewal.lost.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  try {
    await whileHeld(
      renewer,
      { name, lease },
      () => refusedWhenLost(name, work),
      () => cancelStatement(c, lease.ms / 4),
    );
  } finally {
    await release(c, name, lease);
  }
}
