import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Edge } from '../edges.ts';
import type { Write } from '../hooks/types.ts';
import { repair, type Holds } from '../repair.ts';

// The edges into the removed rows and which values name them.
export type Fix = { es: Edge[]; holds: Holds };

// A value naming one of `uids`: the uid itself, or a pair's row.
export function heldIn(uids: Iterable<string>): Holds {
  const gone = new Set(uids);

  return (v) => gone.has(v) || gone.has(v?.row);
}

// Each referring row written once, per table, through the write path: validated whole, its formulas follow.
export async function writeRepaired(write: Write, ctx: Ctx, left: { table: string; id: string }[], fix: Fix) {
  const tables = await ctx.tables();
  for (const name of new Set(left.map((b) => b.table))) {
    const ids = left.filter((b) => b.table === name).map((b) => b.id);
    const found = await ctx.store.byId(tables.find((t) => t.name === name)!.uid, ids);
    const repaired = (data: unknown) => fix.es.filter((f) => f.table === name).reduce(repair(fix.holds), data);
    await write(ctx, [{ name, rows: found.map((r) => ({ id: r.id, uid: r.uid, data: repaired(r.data) })) }]);
  }
}
