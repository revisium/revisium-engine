import type { Select } from '../../foundation/types/index.ts';
import type { Pass } from '../jobs/index.ts';
import type { Row, Step } from './types.ts';
import { listFailing } from './cast-failures.ts';
import { copyPage } from './store/copy.ts';
import { derivePage } from './store/rows.ts';

// A page of Draft rows copied into G through the kind's `copy`; values it cannot take are listed (the kind refuses
// them after its last transform pass), values it erases and its counts go to the kind.
export async function transform({ ctx, job, kind }: Step, pass: Pass) {
  const r = await copyPage(ctx.q, job, pass.tbl, kind.copy?.(job, pass.tbl));
  listFailing(
    job,
    r.bad.map((id: string) => ({ table: pass.name, id })),
  );
  kind.lost?.(job, pass.tbl, pass.name, r.lost);
  kind.counted?.(job, r.counts);
  job.scanned += r.n;
  return r.n ? r.last : null;
}

// Rows a user wrote meanwhile are left to their replay: at D they may still be in the old shape.
export async function derive(s: Step, pass: Pass) {
  const { ctx, job, kind } = s;
  const rows = await derivePage(ctx.q, job, pass.tbl, { match: kind.match?.(job), only: !!kind.only });
  if (rows.length) {
    await apply(s, pass.name, rows, { all: !!kind.every, staged: !!pass.staged });
  }
  job.scanned += rows.length;
  return rows.length ? rows.at(-1)!.id : null;
}

// Rows of table `name` at G through the kind's change and the write path: written when they differ from what is
// stored, and passed to the hooks then (every row when `all`); removals staged, then verified (`staged`: by a later
// pass of the kind). Returns the removal events staged.
export async function apply(s: Step, name: string, rows: Row[], how: { all: boolean; staged?: boolean }) {
  const { ctx, job, kind } = s;
  const out = rows.map((r) => (r.hit && kind.change ? kind.change(job, r) : r));
  const kept = out.filter((r): r is Row => !!r);
  const bad: Select[] = [];
  const replaced = await s.parts.path.replace(ctx, [{ name, was: rows, out }], {
    all: how.all,
    staged: how.staged ?? false,
    bad: job.dry ? bad : undefined,
    event: kept.length ? await kind.event?.(ctx, job, kept) : undefined,
  });
  job.applied += replaced.written;
  listFailing(job, bad);

  return replaced.staged;
}
