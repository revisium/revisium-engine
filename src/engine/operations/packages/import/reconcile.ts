import { EngineError } from '../../../foundation/types/types.ts';
import { freshStatistics } from '../../../foundation/db/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Job, Pass } from '../../../runtime/jobs/index.ts';
import { adopt, clashing, ofOtherTable, onlyTarget } from '../store/reconcile.ts';

const MIRROR_CAP = 10_000;

// An apply, per loaded table: a package row with no version below re-keyed onto the row holding its id that the package
// does not match (adoption: its uid and `created` kept); then refused: a row of another table of the target, an id held by
// a row the package does not match; `mirror`: rows only the target has are planned for removal.
export async function reconcile(ctx: Ctx, job: Job, pass: Pass) {
  await freshStatistics(ctx.q); // the loads may have doubled the table: plan the passes on its new size
  const q = ctx.q;
  const named = (rs: { id: string }[]) => rs.map((r) => ({ table: pass.name, id: r.id }));
  const other = await ofOtherTable(q, job, pass.tbl);
  if (other.length) {
    throw new EngineError(
      'exists',
      `${pass.name}: rows of the package belong to another table of the target: ${other.map((r) => r.id).join(', ')}`,
      named(other),
    );
  }

  const adopted = await adopt(q, job, pass.tbl);
  job.plan.report.rows[pass.name].adopted += adopted.length;
  const clash = await clashing(q, job, pass.tbl);
  if (clash.length) {
    throw new EngineError(
      'exists',
      `${pass.name}: ids of the package are held by rows it does not match: ${clash.map((r) => r.id).join(', ')}; rename or remove them`,
      named(clash),
    );
  }

  if (job.args.mirror) {
    await planRemoval(ctx, job, pass);
  }

  return null;
}

async function planRemoval(ctx: Ctx, job: Job, pass: Pass) {
  const gone = await onlyTarget(ctx.q, job, pass.tbl, MIRROR_CAP + 1);
  job.plan.remove.push(...gone.map((r) => ({ table: pass.name, tbl: pass.tbl, uid: r.uid, id: r.id })));
  if (job.plan.remove.length > MIRROR_CAP) {
    throw new EngineError(
      'too_large',
      `mirror would remove more than ${MIRROR_CAP} rows: remove them with removeMany first`,
    );
  }
}
