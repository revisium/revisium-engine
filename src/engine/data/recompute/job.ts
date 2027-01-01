import { owe, settle } from '../../versioning/branches/index.ts';
import type { Kind } from '../../runtime/generations/index.ts';
import { derivePass, type Tables } from '../rows/index.ts';

// The `recompute` job kind: every row of a table through the plugins' `prepare` (formulas recompute), written when it
// changes; the dependants of a change too many to recompute inline. Not cancellable (its cause is written). Failed: the
// Draft owes its tables (`stale`, commit refused) until a recompute of them switches or the Draft is reverted.
export const derive = (tables: Tables): Kind => ({
  start: async (ctx, job) => ({ passes: [await derivePass(tables, ctx, job.args.table)] }),
  async failed(q, job) {
    await owe(q, job.branch, job.tables);
  },
  async switched(q, job) {
    await settle(q, job.branch, job.tables);
  },
});
