// The bulk job kinds (patchMany, removeMany): a change of many rows; it reads its table once in a derive pass (jobs/generation.ts). The migration:
// operations/migrations/job/kind.ts; the recompute of a table's derived values: features/derive/dependants.ts.
import { change as patched } from './rows.ts';
import type { Kind, Row } from '../../runtime/jobs/jobs.ts';
import { bulkMatch, removedAt } from '../../runtime/generations/store/generation.ts';
import { derivePass, type Tables } from '../derive/dependants.ts';
import { removedTogether, type WritePath } from './write.ts';

// A bulk job's change of one stored row (also run inline by features/rows/many.ts): null = removed.
export const change = (args: any, r: Row): Row | null => (args.remove ? null : patched(args, r));

// Every row of a table that matches `where` (or the resolved `uids`): a JSON Patch applied (rows.ts), or the row removed: all removals staged in the pass, then verified in a pass of their own (a removal policy meets
// survivors only, however many chunks the rows span).
export const bulk = (engine: { schemas: Tables; path: WritePath }): Kind => ({
  async start(ctx, job) {
    const pass = await derivePass(engine.schemas, ctx, job.args.table);
    return {
      passes: job.args.remove
        ? [
            { ...pass, staged: true },
            { ...pass, step: 'verify' },
          ]
        : [pass],
    };
  },
  match: (job) => bulkMatch(job.plan.passes[0].tbl, job.args.uids, job.args.where),
  only: true,
  change: (job, r) => change(job.args, r),
  result: (job) => ({ rows: Number(job.applied) }), // rows removed and written
  steps: {
    async verify(ctx, job, pass) {
      const gone = await removedAt(ctx.q, job, pass.tbl, job.cursor);
      if (gone.length) await engine.path.verify(ctx, [removedTogether(pass.name, gone)]);
      return gone.at(-1)?.uid ?? null;
    },
  },
});
