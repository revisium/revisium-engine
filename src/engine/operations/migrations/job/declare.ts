import type { Q } from '../../../foundation/db/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';
import type { Schemas } from '../../../data/tables/index.ts';
import type { Edges } from '../../../data/refs/index.ts';
import { byUid, registerIndexes, specsOfTable } from '../../../data/indexes/index.ts';

type Uses = { schemas: Schemas; edges: Edges };

// After the sweep, in its job's fenced transaction on the worker's client: the indexes of the target tables as at G,
// registered with an index job of the branch, in uid order (`byUid`).
export async function declareTargets(engine: Uses, q: Q, job: Job, targets: { uid: string }[]): Promise<void> {
  const uids = new Set(targets.map((t) => t.uid));
  const tables = await engine.schemas.tables(q, { branch: job.branch, rev: job.seq! });
  for (const t of byUid(tables.filter((x) => uids.has(x.uid)))) {
    await registerIndexes(q, job.branch, t.uid, specsOfTable(engine.edges, t.schema));
  }
}
