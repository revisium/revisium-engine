import { returnToSavepoint, setSavepoint, type Q } from '../../foundation/db/index.ts';
import { calls } from './context.ts';

// Before the commit of a write transaction or of a job's step, its facts go to the recorder with the queue of its
// storage's upkeep steps. A call's go even when there are none, as the call itself may be the event; a job step's only
// with facts. A replay records nothing.
export async function recorded(q: Q, k = calls.getStore()): Promise<void> {
  const facts = k?.facts?.splice(0) ?? [];
  if (!k?.rec || k.replayed || (k.job && !facts.length)) {
    return;
  }
  const owner = k.rec.storage.name;
  await k.rec.record(q, k, facts, (branch, step) => k.upkeep.queueOwnerStep(q, branch, owner, step));
}

// A replay group's savepoint returns the count of facts noted so far; its rollback drops those noted after it.
export async function savepoint(q: Q): Promise<number> {
  await setSavepoint(q);
  return calls.getStore()?.facts?.length ?? 0;
}

export async function rollbackToSavepoint(q: Q, mark: number): Promise<void> {
  await returnToSavepoint(q);
  calls.getStore()?.facts?.splice(mark);
}
