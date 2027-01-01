import type { Wait } from '../../foundation/types/index.ts';
import type { Scope } from '../../foundation/db/index.ts';
import { untouched } from '../../versioning/call-context/index.ts';
import type { Plan, Work } from '../../runtime/jobs/index.ts';
import type { Ctx, Enqueue } from '../../runtime/plugin-host/index.ts';
import type { Guarded, InDraft } from '../../runtime/draft-states/index.ts';

type Uses = { inDraft: InDraft; inDraftExclusively: InDraft; work: Work };

// `make` refuses what it can now and returns nothing when there is nothing to do; `pending`: the jobs building the
// indexes the job's plan declared.
export type DraftJob = {
  branch: string;
  op: Guarded;
  make: (ctx: Ctx) => Promise<Enqueue | undefined>;
  pending?: (plan: Plan) => Promise<string[]>;
};

export async function runDraftJob(engine: Uses, s: Scope, request: DraftJob, o: Wait = {}) {
  const enqueued = async (ctx: Ctx) => {
    const e = await request.make(ctx);
    const id = e && (await ctx.enqueue(e));
    // Nothing changed yet: a refused job leaves the Draft's version.
    untouched();
    return id;
  };
  const id = await inDraftFor(engine, request.op)(s, request.branch, request.op, enqueued);
  return engine.work.operation(s, id, o, request.pending);
}

function inDraftFor({ inDraft, inDraftExclusively }: Uses, op: Guarded): InDraft {
  if (op === 'import') {
    return inDraftExclusively;
  }

  return inDraft;
}
