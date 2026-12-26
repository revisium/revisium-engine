import type pg from 'pg';
import type { Q } from '../../../foundation/db/index.ts';
import { writeTransaction } from '../../../versioning/calls/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';
import type { Schemas } from '../../../data/tables/catalog.ts';
import type { Edges } from '../../../data/refs/edges.ts';
import { registerIndexes, specsOfTable } from '../../../data/indexes/index.ts';

type Uses = { db: pg.Pool; schemas: Schemas; edges: Edges };

// After the sweep: the indexes of the target tables as at G, registered with an index job of the branch.
export async function declareTargets(engine: Uses, q: Q, job: Job, targets: { uid: string }[]): Promise<void> {
  const uids = new Set(targets.map((t) => t.uid));
  const tables = await engine.schemas.tables(q, { branch: job.branch, rev: job.seq! });
  for (const t of tables.filter((x) => uids.has(x.uid))) {
    await writeTransaction(engine.db, (c) =>
      registerIndexes(c, job.branch, t.uid, specsOfTable(engine.edges, t.schema)),
    );
  }
}
