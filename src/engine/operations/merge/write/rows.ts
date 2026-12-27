import { EngineError } from '../../../foundation/types/types.ts';
import type { Write } from '../plan/planning.ts';
import { moveRows } from './moves.ts';
import type { Table, Writing } from './writing.ts';

// The row writes: renames and removals, then the puts of each table (prepared and validated by the write path).
export async function writeRows(m: Writing, rows: Write[], schemas: Map<string, Table>): Promise<void> {
  await moveRows(m, rows, (tbl) => schemas.get(tbl)?.name ?? '');
  for (const tbl of new Set(rows.filter((w) => w.to).map((w) => w.tbl))) {
    const t = tableHere(m, schemas, rows, tbl);
    const puts = rows.filter((w) => w.tbl === tbl && w.to).map((w) => ({ uid: w.uid, ...w.to! }));
    const { events } = await m.engine.path.stage(m.ctx, [{ name: t.name, t, rows: puts }]);
    m.events.push(...events);
  }
}

// A table the rows go into exists in the target; else the selection left it out, or the sides conflict.
function tableHere(m: Writing, schemas: Map<string, Table>, rows: Write[], tbl: string): Table {
  const t = schemas.get(tbl);
  if (!t) {
    throw new EngineError(
      m.req.opts.select ? 'incomplete_selection' : 'merge_conflict',
      `table missing in ${m.req.branch}`,
      [{ table: rows.find((w) => w.tbl === tbl)!.table }],
    );
  }

  return t;
}
