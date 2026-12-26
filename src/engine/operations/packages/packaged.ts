import type { Wait } from '../../foundation/types/types.ts';
import type { Scope } from '../../foundation/db/index.ts';
import { buildingJobs } from '../../data/indexes/index.ts';
import { runDraftJob, type Saving } from '../migrations/index.ts';
import { admitImport, type Args as Package } from './import.ts';

// A package into a Draft (import.ts); an apply's report is its result.
export const packaged = (engine: Saving, s: Scope, branch: string, args: Package, o: Wait) =>
  runDraftJob(
    engine,
    s,
    {
      branch,
      op: 'import',
      make: (ctx) => admitImport(ctx, args),
      pending: (plan) =>
        buildingJobs(
          engine.db,
          [...plan.staged, ...plan.targets].map((t: { uid: string }) => t.uid),
        ),
    },
    o,
  );
