import type { MigrateResult } from '../../../foundation/types/index.ts';
import type { Plan } from '../../../runtime/jobs/index.ts';
import type { Target } from '../save-plan/plan.ts';

// `changed` counts, per input op, the rows it changes, then the rows it loses, then the rows the markers lose.
export function emptyCounts(inputOps: number): number[] {
  return Array.from({ length: 2 * inputOps + 1 }, () => 0);
}

export function addCounts(changed: number[], counts: number[]): number[] {
  return changed.map((x, i) => x + counts[i]);
}

export function report(made: Plan): MigrateResult {
  const n = made.ops.length;
  return {
    schemas: Object.fromEntries(made.targets.map((t: Target) => [t.name, t.schema])),
    ops: made.ops,
    changed: made.changed.slice(0, n),
    failing: made.failing ?? [],
    loss: lossOf(made.changed, n),
  };
}

export function emptyReport(): MigrateResult {
  return { schemas: {}, ops: [], changed: [], failing: [], loss: [] };
}

function lossOf(changed: number[], n: number): number[] {
  const perOp = changed.slice(n, 2 * n);
  const markers = changed[2 * n];
  if (!markers) {
    return perOp;
  }

  return [...perOp, markers];
}
