import type { Leg } from '@revisium/formula';
import { SYS, type Ctx, type ReadEdge } from '../../../contract.ts';
import { nodeAt, pathOf } from '../model/places.ts';
import { tableOf, worldOf, type World } from '../model/tables-at-point.ts';
import { graph } from './graph.ts';
import type { Mark } from './types.ts';

// The plugin's read edges: each read that leaves the row, as the hops it follows or the backlink it aggregates.
export async function reads(ctx: Ctx): Promise<ReadEdge[]> {
  const w = await worldOf(ctx);

  return graph(w).uses.map(({ table, read }) => edgeOf(w, table, read.legs!));
}

// `name`: it observes ids (the referrers, or the id of a linked row).
function edgeOf(w: World, table: string, legs: readonly Leg[]): ReadEdge {
  const marks = legs.map((l) => l.via as Mark | undefined);
  const first = marks[0];
  const back = first && 'back' in first ? { table: first.back, link: first.link } : undefined;
  const tableAt = (j: number) => (j ? (marks[j] as { to: string }).to : table);
  const hops = legs.slice(0, -1).map((leg, j) => ({
    from: tableAt(j),
    path: pathOf(nodeAt(tableOf(w, tableAt(j)).nodes, leg.place)!.path!),
    to: (marks[j + 1] as { to: string }).to,
  }));
  const last = legs.length - 1;
  const readsId = !back && nodeAt(tableOf(w, tableAt(last)).nodes, legs[last].place)?.schema[SYS] === 'id';

  return { table, back, hops, name: !!back || readsId };
}
