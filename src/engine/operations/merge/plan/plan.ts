import { EngineError, type MergeOptions } from '../../../foundation/types/types.ts';
import type { Q } from '../../../foundation/db/index.ts';
import { castFailed } from '../../../runtime/generations/index.ts';
import { CATALOG } from '../../../versioning/versions/index.ts';
import { placeDefinitions } from './definitions.ts';
import type { Changed, Planning, Rules, Sides, Write } from './planning.ts';
import { startPlanning } from './reading.ts';
import { replaySteps } from './replay.ts';
import { mergeChange } from './row.ts';

// The writes that bring `theirs` into the Draft `ours`, and `mine`: the rows the target changed since the base. Tables
// and definitions first: their steps decide how the rows are read.
export async function plan(
  q: Q,
  sides: Sides,
  opts: MergeOptions,
  rules: Rules,
): Promise<{ writes: Write[]; mine: Changed[] }> {
  const pl = await startPlanning(q, sides, opts, rules);
  for (const c of pl.changes.filter((x) => x.tbl === CATALOG)) {
    mergeChange(pl, c);
  }

  refuseSplitStep(pl);
  placeDefinitions(pl);
  await replaySteps(pl);
  refuseFailedReplay(pl);
  for (const c of pl.changes.filter((x) => x.tbl !== CATALOG)) {
    mergeChange(pl, c);
  }

  refuseConflicts(pl);
  return { writes: pl.writes, mine: pl.mine };
}

// Entries of one step travel together: a selection that splits a step names the rest.
function refuseSplitStep(pl: Planning): void {
  const taken = new Set([...pl.steps.values()].flatMap((s) => (s.o ?? []).map((e) => e.g)));
  const split = pl.skipped.filter(([, l]) => l?.some((e) => taken.has(e.g)));
  if (split.length) {
    throw new EngineError(
      'incomplete_selection',
      `select also: ${split.map(([t]) => t).join(', ')} (the same schema step)`,
      split.map(([table]) => ({ table })),
    );
  }
}

function refuseFailedReplay(pl: Planning): void {
  if (pl.failed.length) {
    throw castFailed(pl.failed);
  }

  if (pl.lost.length) {
    throw new EngineError(
      'data_loss',
      `the merged steps erase values of rows edited in this Draft: ${pl.lost.map((r) => r.id).join(', ')}; merge with { allowLoss: true } to accept`,
      pl.lost,
    );
  }
}

function refuseConflicts(pl: Planning): void {
  if (pl.conflicts.length) {
    throw new EngineError(
      'merge_conflict',
      `changed on both sides: ${pl.conflicts.map((x) => JSON.stringify(x)).join(', ')}`,
      pl.conflicts,
    );
  }
}
