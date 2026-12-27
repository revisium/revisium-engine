import type { EngineError } from '../../../foundation/types/types.ts';
import type { Write } from '../plan/planning.ts';
import { moveRows } from './moves.ts';
import type { Table, Writing } from './writing.ts';

// `tableMissing(table)`: the refusal when rows go into a table the target lacks.
type TableMissing = (table: string) => EngineError;

// The row writes: renames and removals, then the puts of each table (prepared and validated by the write path).
export async function writeRows(m: Writing, rows: Write[], schemas: Map<string, Table>, tableMissing: TableMissing) {
  await moveRows(m, rows, (tbl) => schemas.get(tbl)?.name ?? '');
  for (const tbl of new Set(rows.filter((w) => w.to).map((w) => w.tbl))) {
    const t = schemas.get(tbl);
    if (!t) {
      throw tableMissing(rows.find((w) => w.tbl === tbl)!.table);
    }

    const puts = rows.filter((w) => w.tbl === tbl && w.to).map((w) => ({ uid: w.uid, ...w.to! }));
    const { events } = await m.path.stage(m.ctx, [{ name: t.name, t, rows: puts }]);
    m.events.push(...events);
  }
}
