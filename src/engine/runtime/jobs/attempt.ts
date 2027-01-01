import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { EngineError } from '../../foundation/types/index.ts';
import { alone, clientsWithin, releaseClient, rollback, type Q } from '../../foundation/db/index.ts';
import { clearTries, claimJob, failJob, unclaim, type Claim } from './store/worker.ts';
import { jobLease, release, type Lease } from './store/leases.ts';
import { writeHoldingJob } from './fence.ts';
import { whileHeld, type Renewal } from './renewal.ts';
import { NEVER, Stopped, stoppable } from './stop.ts';
import { LAPSED, stepJob, type Steps } from './run-step.ts';

const LOCK_TIMEOUT = '55P03';

// One attempt at a time per job, under its lease. The attempt takes its two clients within a quarter of the lease: one
// for the claim, the step, a failure and the work after the commit, one for the heartbeat that renews the lease until
// the attempt ends. A try is charged with the lease, before the step, so a step that kills the process counts too (a
// server crash may lose the charge: it does not wait for the flush); a step that commits clears them. False: another
// attempt holds the job. `stop` ends the attempt at once: no job is claimed once it has aborted, the step's statements
// are cancelled or refused, and the try it was charged given back.
export async function attemptJob(steps: Steps, id: string, ms: number, stop = NEVER): Promise<boolean> {
  if (stop.aborted) {
    return false;
  }
  const lease: Lease = { holder: randomUUID(), ms };
  const clients = await clientsWithin(steps.db, 2, ms / 4);
  if (!clients) {
    throw new Error(`no connections for a job attempt within ${ms / 4} ms`);
  }
  const [c, renewer] = clients;
  try {
    const out = await attemptOn(steps, c, id, { lease, renewer, stop });
    renewer.release();
    return out;
  } catch (e) {
    renewer.release(true); // a renewal may have failed on it
    throw e;
  } finally {
    releaseClient(c);
  }
}

// A lost job lease aborts `lost`: index work stops waiting for a name. What the step and the work after its commit write
// checks the lease in its own transaction, so a lost attempt commits nothing.
async function attemptOn(
  steps: Steps,
  c: pg.PoolClient,
  id: string,
  { lease, renewer, stop }: Omit<Stoppable, 'lost' | 'claim'>,
): Promise<boolean> {
  const claim = await alone(c, () => claimJob(c, id, lease));
  if (!claim) {
    return false;
  }
  const lost = new AbortController();
  const renewal = { lease, renewer, lost: lost.signal, stop, claim };
  const held = { name: jobLease(id), lease };
  try {
    await whileHeld(
      renewer,
      held,
      () => stepOrFailure(steps, c, id, renewal),
      async (why) => lost.abort(why),
    );
    return true;
  } finally {
    await release(c, held.name, lease).catch(() => undefined);
  }
}

type Stoppable = Renewal & { stop: AbortSignal; claim: Claim };

// A step that the engine's close stopped is not a failed try: the claim is undone, and the job waits for any worker as it
// was before it.
async function stepOrFailure(steps: Steps, c: pg.PoolClient, id: string, renewal: Stoppable) {
  const step = () => stepJob(steps, c, id, renewal);
  await stoppable(c, renewal.stop, renewal.lease.ms / 4, step).catch(async (e) => {
    await rollback(c);
    if (e instanceof Stopped) {
      await writeHoldingJob(c, id, renewal.lease, () => unclaim(c, id, renewal.claim));
    } else if (e !== LAPSED) {
      await writeHoldingJob(c, id, renewal.lease, () => failed(c, id, e));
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
