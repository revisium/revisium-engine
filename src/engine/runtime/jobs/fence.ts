import { alone, type Q } from '../../foundation/db/index.ts';
import { lostLease } from './renewal.ts';
import { holdsLocked, jobLease, type Lease } from './store/leases.ts';
import { lockJob } from './store/worker.ts';

// The lease row of `name` locked until the transaction ends; refused, the lease lost, when `lease` no longer holds it.
export async function fenced(q: Q, name: string, lease: Lease): Promise<void> {
  if (!(await holdsLocked(q, name, lease))) {
    throw lostLease(name);
  }
}

// `write` in a transaction of its own on `c` that locks the job row, then the lease row, as a step does; refused when
// the attempt no longer holds the job.
export async function writeHoldingJob<T>(c: Q, id: string, lease: Lease, write: () => Promise<T>): Promise<T> {
  return alone(c, async () => {
    await lockJob(c, id);
    await fenced(c, jobLease(id), lease);
    return write();
  });
}
