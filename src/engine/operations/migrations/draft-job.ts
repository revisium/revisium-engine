import type { Wait } from '../../foundation/types/types.ts';
import type { Scope } from '../../foundation/db/index.ts';
import { untouched } from '../../versioning/calls/index.ts';
import type { Plan } from '../../runtime/jobs/jobs.ts';
import type { Work } from '../../runtime/jobs/control.ts';
import type { Ctx, Enqueue } from '../../runtime/plugin-host/plugin.ts';
import type { Guarded, InDraft } from '../../runtime/draft-guard/guards.ts';

type Uses = { inDraft: InDraft; work: Work };

// `make` refuses what it can now and returns nothing when there is nothing to do; `pending`: the jobs building the
// indexes the job's plan declared.
export type DraftJob = {
  branch: string;
  op: Guarded;
  make: (ctx: Ctx) => Promise<Enqueue | undefined>;
  pending?: (plan: Plan) => Promise<string[]>;
};

export async function runDraftJob({ inDraft, work }: Uses, s: Scope, request: DraftJob, o: Wait = {}) {
  const enqueued = async (ctx: Ctx) => {
    const e = await request.make(ctx);
    const id = e && (await ctx.enqueue(e));
    // Nothing changed yet: a refused job leaves the Draft's version.
    untouched();
    return id;
  };
  const id = await inDraft(s, request.branch, request.op, enqueued, request.op === 'import');
  return work.operation(s, id, o, request.pending);
}
