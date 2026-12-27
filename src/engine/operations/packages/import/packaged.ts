import type { Wait } from '../../../foundation/types/types.ts';
import { buildingJobs } from '../../../data/indexes/index.ts';
import type pg from 'pg';
import type { InDraft } from '../../../runtime/draft-guard/index.ts';
import type { Work } from '../../../runtime/jobs/index.ts';
import { runDraftJob } from '../../migrations/index.ts';
import { admitImport } from './admission.ts';
import type { Args as Package } from './types.ts';
import type { Handle } from '../types.ts';

type Uses = { db: pg.Pool; inDraft: InDraft; inDraftExclusively: InDraft; work: Work };

// An import or apply as a waited job (importer.ts); an apply's report is its result.
export const packaged = ({ engine, s }: Handle<Uses>, branch: string, args: Package, o: Wait) =>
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
