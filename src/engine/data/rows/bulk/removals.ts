import type { Job } from '../../../runtime/jobs/index.ts';
import type { Ctx, Event } from '../../../runtime/plugin-host/index.ts';
import type { Removed } from '../../../runtime/generations/index.ts';
import { refuseOrRepairRemoved, type Edges } from '../../refs/index.ts';
import type { WritePath } from '../path/path.ts';
import { removedTogether } from '../path/removed.ts';
import { removedAtG } from '../store/bulk.ts';

type Uses = { edges: Edges; path: WritePath };

// Every row the job removed from table `name` so far, checked and its referrers repaired as one removal, the rows
// repaired before (job.plan) counted with them.
export async function repairRemoved(engine: Uses, ctx: Ctx, job: Job, table: { name: string; tbl: string }) {
  job.plan.repaired = await refuseOrRepairRemoved(
    { edges: engine.edges, write: engine.path.write },
    ctx,
    { name: table.name, gone: removedAtG(job, table.tbl) },
    job.plan.repaired ?? [],
  );
}

// The matching rows a replay removed: checked with all the others, then their removal verified.
export async function repairReplayed(engine: Uses, ctx: Ctx, job: Job, removed: Removed[]) {
  const events: Event[] = [];
  for (const { name, rows } of removed) {
    await repairRemoved(engine, ctx, job, { name, tbl: rows[0].tbl });
    events.push(removedTogether(name, rows));
  }
  await engine.path.verify(ctx, events);
}
