import { EngineError, type Path, type Select } from '../../foundation/types/types.ts';
import { get, uniq } from '../../foundation/kit/data.ts';
import type { Edges } from '../../data/refs/edges.ts';
import { CATALOG } from '../../versioning/versions/index.ts';
import type { Change, Run } from './run.ts';
import type { Taken } from './taken.ts';

// What the base knows a selection needs before anything is written: refused, incomplete_selection.
export function refuseIncomplete(edges: Edges, run: Run, taken: Taken): void {
  const missing = [
    ...(run.commit ? newTablesLeftOut(run, taken) : []),
    ...migrationLeftOut(run, taken),
    ...taken.fielded.flatMap((x) => fieldsNeed(edges, run, taken, x)),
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
function fieldsNeed(edges: Edges, run: Run, taken: Taken, x: Change): Select[] {
  const table = run.names.get(x.tbl)!;
  const nodes = run.tables.find((t) => t.uid === x.tbl)?.nodes ?? [];
  const arrayAt = (path: Path) =>
    Array.isArray(get(taken.now.get(x.uid)?.data, path)) || Array.isArray(get(taken.prev.get(x.uid)?.data, path));
  const out: Select[] = [];
  if (x.id !== x.was) {
    out.push({ table, id: (x.id ?? x.was)! });
  }

  for (const p of taken.paths.get(x.uid)!) {
    const pair = edges.pairOf(nodes, p);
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
