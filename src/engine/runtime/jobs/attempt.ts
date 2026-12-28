import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { EngineError } from '../../foundation/types/index.ts';
import { rollback } from '../../foundation/db/index.ts';
import { clearTries, claimJob, failJob } from './store/worker.ts';
import { release, renew, type Lease } from './store/leases.ts';
import { LAPSED, stepJob, type Steps } from './step.ts';

const LOCK_TIMEOUT = '55P03';

// One attempt at a time per job, under its lease, renewed by a heartbeat until the attempt ends. A try is charged with
// the lease, before the step, so a step that kills the process counts too (a server crash may lose the charge: it does
// not wait for the flush); a step that commits clears them. False: another attempt holds the job.
export async function attemptJob(steps: Steps, id: string, ms: number): Promise<boolean> {
  const l: Lease = { holder: randomUUID(), ms };
  if (!(await claimJob(steps.db, id, l))) {
    return false;
  }
  const stop = heartbeat(() => renew(steps.db, l), l.ms / 4);
  try {
    await stepOnItsClient(steps, id, l);
    return true;
  } finally {
    stop();
    await release(steps.db, `job:${id}`, l).catch(() => undefined);
  }
}

async function stepOnItsClient(steps: Steps, id: string, l: Lease) {
  const c = await steps.db.connect();
  try {
    await stepJob(steps, c, id, l).catch(async (e) => {
      await rollback(c);
      if (e !== LAPSED) {
        await failed(steps.db, id, e);
      }
    });
  } finally {
    c.release();
  }
}

// A refusal fails the job; a lock wait that timed out is retried at no charge; anything else is retried with
// back-off.
async function failed(db: pg.Pool, id: string, e: any) {
  const error = {
    code: e instanceof EngineError ? e.code : 'internal',
    message: String(e?.message ?? e),
    subjects: e?.subjects ?? [],
  };
  if (e?.code === LOCK_TIMEOUT) {
    await clearTries(db, id);
  } else {
    await failJob(db, id, error, e instanceof EngineError);
  }
}

// Calls `beat` every `ms`, each call after the one before has ended, until the returned stop.
function heartbeat(beat: () => Promise<unknown>, ms: number) {
  let on = true;
  let timer: NodeJS.Timeout | undefined;
  const next = () => {
    if (on) {
      timer = setTimeout(
        () =>
          void beat()
            .catch(() => undefined)
            .finally(next),
        ms,
      );
    }
  };
  next();
  return () => {
    on = false;
    clearTimeout(timer);
  };
}
