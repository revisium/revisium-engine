import type pg from 'pg';
import { EngineError } from '../../../foundation/types/types.ts';
import { FIRST_N } from '../../../foundation/types/limits.ts';
import type { Q } from '../../../foundation/db/index.ts';
import { holdMigration } from '../../../versioning/branches/index.ts';
import { logLoss } from '../../../versioning/versions/index.ts';
import type { Copy, Job, Kind } from '../../../runtime/jobs/jobs.ts';
import type { Plugin } from '../../../runtime/plugin-host/plugin.ts';
import { castFailed } from '../../../runtime/generations/generation.ts';
import type { Schemas } from '../../../data/tables/catalog.ts';
import type { Edges } from '../../../data/refs/edges.ts';
import type { WritePath } from '../../../data/rows/write.ts';
import type { Target } from '../front/plan.ts';
import { migrationCopy } from '../transform/copy.ts';
import { transform } from '../transform/transform.ts';
import { declareTargets } from './declare.ts';
import { addCounts, report } from './report.ts';
import { startMigration } from './start.ts';

export type Uses = { db: pg.Pool; plugins: Plugin[]; schemas: Schemas; edges: Edges; path: WritePath };

export const migrate = (engine: Uses): Kind => ({
  start: (ctx, job) => startMigration(engine, ctx, job),
  copy: copyThroughSteps,
  lost: acceptLossOrRefuse,
  counted: (job, counts) => {
    job.plan.changed = addCounts(job.plan.changed, counts);
  },
  transformed: refuseUncastable,
  every: true,
  switched: holdMigrationAndLogLoss,
  declare: (q, job) => declareTargets(engine, q, job, job.plan.targets),
  result: (job) => report(job.plan),
});

// References resolve at G, the generation's copy's parameter $4.
function copyThroughSteps(job: Job, tbl: string): Copy {
  const t = (job.plan.targets as Target[]).find((x) => x.uid === tbl);
  if (!t?.rows.length) {
    return { joins: '', out: 's.data', bad: [], changed: true };
  }

  return { ...migrationCopy(transform(t.rows, '$4'), t.src, job.plan.ops.length), changed: true };
}

function acceptLossOrRefuse(job: Job, tbl: string, name: string, ids: string[]): void {
  if (ids.length === 0 || job.dry) {
    return;
  }

  if (!job.args.loss) {
    throw new EngineError(
      'data_loss',
      `the step erases values of rows edited in this Draft: ${ids.slice(0, FIRST_N).join(', ')}; save with { allowLoss: true } to accept`,
      ids.slice(0, FIRST_N).map((id) => ({ table: name, id })),
    );
  }

  const lost = job.plan.loss?.[tbl] ?? [];
  job.plan.loss = { ...job.plan.loss, [tbl]: [...new Set([...lost, ...ids])] };
}

function refuseUncastable(job: Job): void {
  const rows = (job.plan.failing ?? []).slice(0, FIRST_N);
  if (rows.length > 0 && !job.dry) {
    throw castFailed(rows);
  }
}

// A document save joins the migration the Draft holds.
async function holdMigrationAndLogLoss(q: Q, job: Job): Promise<void> {
  if (job.plan.targets.length) {
    const tables = job.plan.targets.map((t: Target) => t.uid);
    await holdMigration(q, job.branch, job.args.name !== undefined, tables);
  }

  for (const [tbl, ids] of Object.entries(job.plan.loss ?? {}) as [string, string[]][]) {
    await logLoss(q, { branch: job.branch, rev: job.seq! }, tbl, ids.length);
  }
}
