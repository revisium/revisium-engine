import { EngineError, type Select } from '../../foundation/types/types.ts';
import type { Job } from '../jobs/index.ts';

// A preview lists the rows that refuse it, up to CAP.
const CAP = 100;

// Values a migration's cast cannot take, written before the job (its transform passes) or while it ran (a replay).
export const castFailed = (rows: Select[]) =>
  new EngineError('cast_failed', `values cannot be cast in rows: ${rows.map((r) => r.id).join(', ')}`, rows);

export function listFailing(job: Job, rows: Select[]) {
  const byKey = new Map(
    [...(job.plan.failing ?? []), ...rows].map((r) => [JSON.stringify([r.table, r.id, r.path]), r]),
  );
  job.plan.failing = [...byKey.values()].slice(0, CAP);
}
