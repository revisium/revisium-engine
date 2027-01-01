import type { Pass } from '../../../runtime/jobs/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { removedAt, type Kind, type Row } from '../../../runtime/generations/index.ts';
import type { WritePath } from '../write-path/path.ts';
import { removedTogether } from '../write-path/removed.ts';
import { applyPatch } from '../patch/apply.ts';
import type { Tables } from '../types.ts';
import { bulkMatch } from './store/job.ts';
import type { Edges } from '../../refs/index.ts';
import { checkRemovalPlan, repairRemoved, repairReplayed } from './removals.ts';

// A bulk job's change of one stored row (also run inline by `many`): null = removed.
export const changeRow = (args: any, r: Row): Row | null => (args.remove ? null : applyPatch(args, r));

// A pass that reads table `name` once through the write path (a job's derive step).
export const derivePass = async (tables: Tables, ctx: Ctx, name: string) => ({
  tbl: (await tables.table(ctx.q, ctx.p, name)).uid,
  name,
  step: 'derive' as const,
});

// The bulk job kinds (patchMany, removeMany): every row of a table that matches `where` (or the resolved `uids`) a
// JSON Patch applied, or removed: all removals staged in the pass, their referrers checked and repaired at once, then
// their removal verified in a pass of their own (a removal policy meets survivors only, however many chunks the rows
// span); the matching rows a replay removes, likewise after each drain.
export const bulk = (engine: { schemas: Tables; path: WritePath; edges: Edges }): Kind => ({
  async start(ctx, job) {
    const passes = bulkPasses(await derivePass(engine.schemas, ctx, job.args.table), job.args.remove);
    return job.args.remove ? { passes, decided: false } : { passes };
  },
  match: (job) => bulkMatch(job.plan.passes[0].tbl, job.args.uids, job.args.where),
  only: true,
  change: (job, r) => changeRow(job.args, r),
  result: (job) => ({ rows: Number(job.applied) }), // rows removed and written
  stagesReplayed: (job) => !!job.args.remove,
  checkPlan: (job) => {
    if (job.args.remove) {
      checkRemovalPlan(job);
    }
  },
  drained: (ctx, job, staged) => repairReplayed(engine, ctx, job, staged),
  steps: {
    async removal(ctx, job, pass) {
      await repairRemoved(engine, ctx, job, { name: pass.name, tbl: pass.tbl });
      return null;
    },
    async verify(ctx, job, pass) {
      const gone = await removedAt(ctx.q, job, pass.tbl, job.cursor);
      if (gone.length) {
        await engine.path.verify(ctx, [removedTogether(pass.name, gone, true)]);
      }

      return gone.at(-1)?.uid ?? null;
    },
  },
});

function bulkPasses(pass: Pass, remove: unknown): Pass[] {
  if (remove) {
    return [
      { ...pass, staged: true },
      { ...pass, step: 'removal' },
      { ...pass, step: 'verify' },
    ];
  }

  return [pass];
}
