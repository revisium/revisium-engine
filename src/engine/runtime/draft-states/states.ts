import { EngineError } from '../../foundation/types/index.ts';
import type { Q } from '../../foundation/db/index.ts';
import { UNFINISHED, firstJobIn, migrationHeld, tableNames } from '../jobs/index.ts';
import { staleTables } from '../../versioning/branches/index.ts';

export async function refuseJobIn(q: Q, branch: number, states: string[], kinds: string[] | null = null) {
  const job = await firstJobIn(q, branch, states, kinds);
  if (job) {
    throw new EngineError('job_pending', `job ${job.id} of this branch is ${job.state}; wait for it or cancel it`);
  }
}

async function refuseStale(q: Q, branch: number) {
  const rows = await staleTables(q, branch);
  if (!rows.length) {
    return;
  }
  const names = await tableNames(
    q,
    branch,
    rows.map((r) => r.tbl),
  );
  throw new EngineError(
    'stale',
    `tables wait for a recompute: ${names.join(', ')}; write the source again or revert`,
    names.map((table) => ({ table })),
  );
}

async function refuseMigration(q: Q, branch: number) {
  const { migrated, job } = await migrationHeld(q, branch);
  if (job) {
    throw new EngineError('job_pending', `job ${job} of this branch migrates; wait for it or cancel it`);
  }
  if (migrated) {
    throw new EngineError('migration_pending', 'the Draft already holds a migration; commit or revert it first');
  }
}

// A migration and a change of many rows exclude each other: the filter and value of the change are encoded against
// the schema the migration changes.
export const rules = {
  job: (q: Q, branch: number) => refuseJobIn(q, branch, UNFINISHED),
  migrating: (q: Q, branch: number) => refuseJobIn(q, branch, ['new', 'run'], ['migrate', 'upgrade']),
  bulking: (q: Q, branch: number) => refuseJobIn(q, branch, ['new', 'run'], ['patchMany', 'removeMany']),
  stale: refuseStale,
  migration: refuseMigration,
};

export type Rule = keyof typeof rules;
