import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';
import { countedAtG } from '../store/staged.ts';
import { NONE } from './plan.ts';

// The rows per table, counted from G against the Draft: what `diff` will show.
export async function report(ctx: Ctx, job: Job) {
  const rows = await countedAtG(ctx.q, job);
  const names = new Map((await ctx.tables()).map((t) => [t.uid, t.name]));
  for (const { tbl, ...counts } of rows) {
    const name = names.get(tbl);
    if (name === undefined) {
      continue;
    }

    job.plan.report.rows[name] ??= { lines: 0, ...NONE };
    Object.assign(job.plan.report.rows[name], counts);
  }

  return null;
}
