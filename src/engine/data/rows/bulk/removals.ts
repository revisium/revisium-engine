import type { Sql } from 'sql-template-tag';
import type { Job } from '../../../runtime/jobs/index.ts';
import type { Ctx, Event } from '../../../runtime/plugin-host/index.ts';
import { refuseOrRepairRemoved, type Edges } from '../../refs/index.ts';
import type { WritePath } from '../path/path.ts';
import { removedAmong, removedAtG } from '../store/bulk.ts';

type Uses = { edges: Edges; path: WritePath };

// Every row the job removed from table `name`, checked and its referrers repaired as one removal (outside the fence);
// `decided` in its plan once they are, so its pages verify without refs' own check.
export async function repairRemoved(engine: Uses, ctx: Ctx, job: Job, table: { name: string; tbl: string }) {
  await repairAmong(engine, ctx, job, { name: table.name, gone: removedAtG(job, table.tbl) });
  job.plan.decided = true;
}

// A plan saved before its removal pass existed (staged, then verify): that pass first.
export async function decideOnce(engine: Uses, ctx: Ctx, job: Job, table: { name: string; tbl: string }) {
  if (!job.plan.decided) {
    await repairRemoved(engine, ctx, job, table);
  }
}

// The matching rows a drain's replay removed: only those probed, the rows repaired before (job.plan) counted with
// theirs; then their removal verified.
export async function repairReplayed(engine: Uses, ctx: Ctx, job: Job, staged: Event[]) {
  for (const [name, uids] of uidsByTable(staged)) {
    await repairAmong(engine, ctx, job, { name, gone: removedAmong(uids) });
  }
  await engine.path.verify(ctx, staged);
}

async function repairAmong(engine: Uses, ctx: Ctx, job: Job, removed: { name: string; gone: Sql }) {
  const uses = { edges: engine.edges, write: engine.path.write };
  job.plan.repaired = await refuseOrRepairRemoved(uses, ctx, removed, job.plan.repaired ?? []);
}

function uidsByTable(staged: Event[]) {
  const byTable = new Map<string, string[]>();
  for (const e of staged) {
    if (e.kind === 'row') {
      byTable.set(e.table, [...(byTable.get(e.table) ?? []), ...(e.before ?? []).map((r) => r.uid)]);
    }
  }

  return byTable;
}
