import type { Ctx, Plugin, ReadEdge } from '../../runtime/plugin-host/index.ts';

// The read edges of the tables at the point: every plugin's `reads` (cross-row formulas), in plugin order.
export const readEdges = async (plugins: Plugin[], ctx: Ctx): Promise<ReadEdge[]> =>
  (await Promise.all(plugins.map((p) => p.reads?.(ctx) ?? Promise.resolve([])))).flat();

// The uid of a table by name, among the tables at the point.
export function uidByName(tables: { name: string; uid: string }[]) {
  const byName = new Map(tables.map((t) => [t.name, t]));

  return (name: string) => byName.get(name)!.uid;
}
