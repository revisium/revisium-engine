import { EngineError } from '../../../foundation/types/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';
import type { Ctx, Event } from '../../../runtime/plugin-host/index.ts';
import { refuseOrRepairRemoved, type Edges, type Gone } from '../../refs/index.ts';
import type { WritePath } from '../write-path/path.ts';
import { removedAmong, removedAtG } from './store/job.ts';

type Uses = { edges: Edges; path: WritePath };

// Every row the job removed from table `name`, checked and its referrers repaired as one removal (outside the fence);
// `decided` in its plan once they are, so its pages verify without refs' own check.
export async function repairRemoved(engine: Uses, ctx: Ctx, job: Job, table: { name: string; tbl: string }) {
  await repairAmong(engine, ctx, job, { name: table.name, gone: { sql: removedAtG(job, table.tbl) } });
  job.plan.decided = true;
}

// A removal plan as this build saves it: staged, removal, verify; `decided` from the start, true past the removal
// pass; the repaired rows by uid. Any other (an earlier build's) fails the job, its generation discarded.
export function checkRemovalPlan(job: Job) {
  const { passes, decided, repaired } = job.plan;
  const shaped = passes.map((x) => x.step).join() === 'derive,removal,verify' && passes[0].staged === true;
  const marked = typeof decided === 'boolean' && (job.pass <= 1 || decided);
  const byUid = repaired === undefined || (Array.isArray(repaired) && repaired.every((u) => typeof u === 'string'));
  if (!(shaped && marked && byUid)) {
    throw new EngineError('invalid_state', 'a removeMany job saved by an earlier build: run it again');
  }
}

// The matching rows a drain's replay removed: only those probed, the rows repaired before (job.plan) counted with
// theirs; then their removal verified.
export async function repairReplayed(engine: Uses, ctx: Ctx, job: Job, staged: Event[]) {
  for (const [name, uids] of uidsByTable(staged)) {
    await repairAmong(engine, ctx, job, { name, gone: { sql: removedAmong(uids), among: uids } });
  }
  await engine.path.verify(ctx, staged);
}

async function repairAmong(engine: Uses, ctx: Ctx, job: Job, removed: { name: string; gone: Gone }) {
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
