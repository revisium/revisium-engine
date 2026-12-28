import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { EngineError } from '../../foundation/types/index.ts';
import { alone, clientsWithin, rollback, type Q } from '../../foundation/db/index.ts';
import { clearTries, claimJob, failJob } from './store/worker.ts';
import { release, type Lease } from './store/leases.ts';
import { whileHeld, type Renewal } from './renewal.ts';
import { LAPSED, stepJob, type Steps } from './step.ts';

const LOCK_TIMEOUT = '55P03';

// One attempt at a time per job, under its lease. The attempt takes its two clients within a quarter of the lease: one
// for the claim, the step, a failure and the work after the commit, one for the heartbeat that renews the lease until
// the attempt ends. A try is charged with the lease, before the step, so a step that kills the process counts too (a
// server crash may lose the charge: it does not wait for the flush); a step that commits clears them. False: another
// attempt holds the job.
export async function attemptJob(steps: Steps, id: string, ms: number): Promise<boolean> {
  const lease: Lease = { holder: randomUUID(), ms };
  const clients = await clientsWithin(steps.db, 2, ms / 4);
  if (!clients) {
    throw new Error(`no connections for a job attempt within ${ms / 4} ms`);
  }
  const [c, renewer] = clients;
  try {
    const out = await attemptOn(steps, c, id, { lease, renewer });
    renewer.release();
    return out;
  } catch (e) {
    renewer.release(true); // a renewal may have failed on it
    throw e;
  } finally {
    c.release();
  }
}

async function attemptOn(steps: Steps, c: pg.PoolClient, id: string, renewal: Renewal): Promise<boolean> {
  if (!(await alone(c, () => claimJob(c, id, renewal.lease)))) {
    return false;
  }
  const held = { name: `job:${id}`, lease: renewal.lease };
  try {
    await whileHeld(renewal.renewer, held, () => stepOrFailure(steps, c, id, renewal), rolledBackAtCommit);
    return true;
  } finally {
    await release(c, held.name, renewal.lease).catch(() => undefined);
  }
}

// A step that outlives its job's lease is stopped by its commit, which rolls back.
const rolledBackAtCommit = async () => undefined;

async function stepOrFailure(steps: Steps, c: pg.PoolClient, id: string, renewal: Renewal) {
  await stepJob(steps, c, id, renewal).catch(async (e) => {
    await rollback(c);
    if (e !== LAPSED) {
      await alone(c, () => failed(c, id, e));
    }
  });
}

// A refusal fails the job; a lock wait that timed out is retried at no charge; anything else is retried with
// back-off.
async function failed(q: Q, id: string, e: any) {
  const error = {
    code: e instanceof EngineError ? e.code : 'internal',
    message: String(e?.message ?? e),
    subjects: e?.subjects ?? [],
  };
  if (e?.code === LOCK_TIMEOUT) {
    await clearTries(q, id);
  } else {
    await failJob(q, id, error, e instanceof EngineError);
  }
}
