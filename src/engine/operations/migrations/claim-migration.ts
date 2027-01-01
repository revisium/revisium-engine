import { EngineError } from '../../foundation/types/index.ts';
import type { Q } from '../../foundation/db/index.ts';
import { takeMigration } from '../../versioning/branches/index.ts';

// A merge that changes a schema takes the Draft's migration; the branch row is locked.
export async function claimMigration(c: Q, branch: number): Promise<void> {
  const { rowCount } = await takeMigration(c, branch);
  if (!rowCount) {
    throw new EngineError('migration_pending', 'the Draft already holds a migration; commit or revert it first');
  }
}
