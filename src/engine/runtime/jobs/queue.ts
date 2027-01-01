import type { Q } from '../../foundation/db/index.ts';
import { calls, noted } from '../../versioning/call-context/index.ts';
import type { Enqueue } from './types.ts';
import { insertJob, pruneFinished, quietKeyed } from './store/queue.ts';

// In the caller's transaction: it starts after that commits. A key that is still new is the same job, so a burst of
// changes folds into one job. A new job that a worker is starting is left alone: it waits for this writer, so it
// covers this change, and there is no lock cycle with the fence.
export async function enqueue(q: Q, branch: number, e: Enqueue): Promise<string> {
  const made = await insertJob(q, branch, e);
  if (made) {
    noted('job', () => ({ job: String(made.id), branch, jobKind: e.kind, phase: 'queued' }));
  }
  const k = made ?? (await quietKeyed(q, branch, e.key));
  if (!k) {
    return enqueue(q, branch, e);
  }
  await pruneFinished(q, branch);
  calls.getStore()?.started.push(String(k.id));
  return String(k.id);
}
