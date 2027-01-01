import { EngineError } from '../../foundation/types/index.ts';
import { uniq } from '../../data/refs/index.ts';
import { refsIn } from '../../foundation/schema-model/index.ts';
import type { Point } from '../../foundation/db/index.ts';
import type { Moved } from '../../runtime/plugin-host/index.ts';
import { catalog } from '../../data/tables/index.ts';
import { CATALOG, taken as heldTwice } from '../../versioning/versions/index.ts';
import { tablesAt, uidsOf, type Run, type Uses } from './request.ts';
import type { Taken } from './take-selection.ts';

// Where the change lands (the new Head; the Draft after a revert): no id held twice, every table and definition
// resolves, and plugins accept the new state.
export async function checkLanding(engine: Uses, run: Run, taken: Taken, result: Point): Promise<void> {
  await refuseIdsHeldTwice(run, taken, result);
  await refuseUnresolved(engine, run, result);
  await checkPlugins(engine, run, taken, result);
}

async function refuseIdsHeldTwice(run: Run, taken: Taken, result: Point): Promise<void> {
  const twice = await heldTwice(run.c, result, uidsOf(taken.chosen.filter((x) => x.tbl !== CATALOG)));
  if (twice.length) {
    throw new EngineError(
      'incomplete_selection',
      `select also: the other row holding ${twice.map((x) => x.id).join(', ')}`,
      twice.map((x) => ({ table: run.names.get(x.tbl)!, id: x.id })),
    );
  }
}

async function refuseUnresolved(engine: Uses, run: Run, result: Point): Promise<void> {
  const cat = (await catalog(run.c, result)).content;
  const gone = uniq(
    cat
      .flatMap((r) => refsIn(r.data.schema))
      .filter((x) => !cat.some((r) => r.id === x) && !(x in engine.schemas.kinds))
      .map((table) => ({ table })),
  );
  if (gone.length) {
    throw new EngineError(
      'incomplete_selection',
      `select also: ${gone.map((m) => m.table).join(', ')} (used where the selection lands)`,
      gone,
    );
  }
}

// Plugins check the new state against the changes it got (a revert reverses each change); a commit also runs
// `beforeCommit`.
async function checkPlugins(engine: Uses, run: Run, taken: Taken, result: Point): Promise<void> {
  const moved = await movedTo(run, taken, result);
  for (const p of engine.hooks) {
    await p.checkPartial?.(engine.ctxOf(run.c, result), moved, engine.ctxOf(run.c, run.commit ? run.draft : run.head));
  }

  if (!run.commit) {
    return;
  }

  for (const p of engine.plugins) {
    await p.beforeCommit?.(engine.ctxOf(run.c, result));
  }
}

async function movedTo(run: Run, taken: Taken, result: Point): Promise<Moved[]> {
  const after = await tablesAt(run.c, result);
  return taken.chosen.map((x) => ({
    table: after.get(x.tbl) ?? run.names.get(x.tbl) ?? '',
    tbl: x.tbl,
    uid: x.uid,
    id: run.commit ? x.id : x.was!,
    was: run.commit ? x.was! : x.id,
    data: [taken.prev.get(x.uid)?.data ?? null, taken.now.get(x.uid)?.data ?? null],
  }));
}
