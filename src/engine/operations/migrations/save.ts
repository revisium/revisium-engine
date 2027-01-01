import type pg from 'pg';
import type { SaveOptions } from '../../foundation/types/index.ts';
import type { Scope } from '../../foundation/db/index.ts';
import type { Plan, Work } from '../../runtime/jobs/index.ts';
import type { Ctx } from '../../runtime/plugin-host/index.ts';
import type { InDraft } from '../../runtime/draft-states/index.ts';
import type { Schemas } from '../../data/tables/index.ts';
import { buildingJobs } from '../../data/indexes/index.ts';
import { runDraftJob } from './draft-job.ts';
import type { Args } from './save-plan/change.ts';
import { migrationToEnqueue } from './job/enqueue.ts';
import { emptyReport } from './job/report.ts';

export type Uses = { db: pg.Pool; schemas: Schemas; inDraft: InDraft; inDraftExclusively: InDraft; work: Work };

// `before` runs in the transaction that enqueues the job.
export type SchemaChange = {
  branch: string;
  op: 'migrate' | 'setSchema' | 'patchSchema';
  args: Args;
  before?: (ctx: Ctx) => Promise<unknown>;
};

export async function migrating(engine: Uses, s: Scope, change: SchemaChange, o: SaveOptions = {}) {
  const loss = o.dry ? undefined : o.allowLoss;
  const make = async (ctx: Ctx) => {
    await change.before?.(ctx);
    const e = await migrationToEnqueue(engine.schemas.refsOf, ctx, {
      ...change.args,
      cast: o.cast,
      loss,
      expect: o.expect,
    });
    return e && { ...e, dry: !!o.dry };
  };
  const pending = (plan: Plan) =>
    buildingJobs(
      engine.db,
      plan.targets.map((t: { uid: string }) => t.uid),
    );
  const op = o.dry ? (`${change.op}(dry)` as const) : change.op;
  const run = await runDraftJob(engine, s, { branch: change.branch, op, make, pending }, o);
  return run.job ? run : { ...run, result: emptyReport() };
}
