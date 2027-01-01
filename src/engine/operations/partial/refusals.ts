import { EngineError, type Path, type Select } from '../../foundation/types/index.ts';
import { get } from '../../foundation/row-data/index.ts';
import { uniq, type Edges } from '../../data/refs/index.ts';
import { CATALOG } from '../../versioning/versions/index.ts';
import type { Change, Drafted, Run } from './request.ts';
import type { Taken } from './take-selection.ts';

// The link pair {table, row} a path of a Draft table lies in, if any: one unit.
type PairAt = (tbl: string, path: Path) => Path | undefined;

// What the base knows a selection needs before anything is written: refused, incomplete_selection.
export function refuseIncomplete(edges: Edges, drafted: Drafted, run: Run, taken: Taken): void {
  const pairAt: PairAt = (tbl, path) => edges.pairOf(drafted.get(tbl)?.nodes ?? [], path);
  const missing = [
    ...(run.commit ? newTablesLeftOut(run, taken) : []),
    ...migrationLeftOut(run, taken),
    ...taken.fielded.flatMap((x) => fieldsNeed(pairAt, run, taken, x)),
  ];
  if (missing.length) {
    throw new EngineError(
      'incomplete_selection',
      `select also: ${uniq(missing)
        .map((m) => JSON.stringify(m))
        .join(', ')}`,
      uniq(missing),
    );
  }
}

function newTablesLeftOut(run: Run, taken: Taken): Select[] {
  const isNew = new Set(run.all.filter((x) => x.tbl === CATALOG && x.was === null).map((x) => x.uid));
  const inNewTableLeftOut = (x: Change) => isNew.has(x.tbl) && !taken.tables.has(x.tbl);
  return taken.chosen.filter(inNewTableLeftOut).map((x) => ({ table: run.names.get(x.tbl)! }));
}

function migrationLeftOut(run: Run, taken: Taken): Select[] {
  if (!taken.inMigration) {
    return [];
  }

  return run.migrated.filter((t) => !taken.tables.has(t)).map((t) => ({ table: run.names.get(t)! }));
}

// A field of a new, removed or renamed row needs the row; a pair {table, row} is one unit; a path into an array needs
// the array.
function fieldsNeed(pairAt: PairAt, run: Run, taken: Taken, x: Change): Select[] {
  const table = run.names.get(x.tbl)!;
  const arrayAt = (path: Path) =>
    Array.isArray(get(taken.now.get(x.uid)?.data, path)) || Array.isArray(get(taken.prev.get(x.uid)?.data, path));
  const out: Select[] = [];
  if (x.id !== x.was) {
    out.push({ table, id: (x.id ?? x.was)! });
  }

  for (const p of taken.paths.get(x.uid)!) {
    const pair = pairAt(x.tbl, p);
    if (pair && pair.length < p.length) {
      out.push({ table, id: x.id!, path: p.slice(0, pair.length) });
    }

    for (let i = 1; i < p.length; i++) {
      if (arrayAt(p.slice(0, i))) {
        out.push({ table, id: x.id!, path: p.slice(0, i) });
      }
    }
  }

  return out;
}
