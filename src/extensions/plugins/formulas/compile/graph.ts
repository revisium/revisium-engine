import { orderOf, type Leg, type PathStep, type Read } from '@revisium/formula';
import { fields } from '../../../contract.ts';
import { bad } from '../model/errors.ts';
import { KEYWORD } from '../model/kind.ts';
import { overlap, stepsAt, stepsOf } from '../model/places.ts';
import type { World } from '../model/tables-at-point.ts';
import { compile, type Compiled } from './compile.ts';
import type { Mark } from './types.ts';

type Use = { table: string; read: Read };
type Target = { table: string; steps: readonly PathStep[] }; // a field of a table: its steps from the row
type Computed = Target & { place: string };
type Tables = { table: string; c: Compiled }[];

const GRAPHS = 1000;

// Every table's formulas, checked for cycles by field across tables, and the reads that leave their row (who uses
// whom); kept per set of table versions, at most GRAPHS in a process (both exported for a test).
export const graphs = new Map<string, { uses: Use[] }>();

export function graph(w: World): { uses: Use[] } {
  const hit = graphs.get(w.key);
  if (hit) {
    return hit;
  }
  const all = w.ts
    .filter((t) => fields(t.nodes, KEYWORD).length)
    .map((t) => ({ table: t.name, c: compile(w, t.name, t) }));
  refuseCycles(all);
  const uses = all.flatMap(({ table, c }) =>
    [...c.document.reads.values()].flat().flatMap((read) => (read.legs ? [{ table, read }] : [])),
  );
  if (graphs.size >= GRAPHS) {
    graphs.delete(graphs.keys().next().value!);
  }
  const made = { uses };
  graphs.set(w.key, made);

  return made;
}

function refuseCycles(all: Tables) {
  const computed = all.flatMap(({ table, c }) =>
    [...c.formulas].map(([place, f]) => ({ table, place, steps: stepsOf(f.keys) })),
  );
  const deps = all.flatMap(({ table, c }) =>
    [...c.document.reads].map(
      ([place, reads]) => [`${table}/${place}`, dependsOn(computed, table, place, reads)] as const,
    ),
  );
  const order = orderOf(new Map(deps));
  if (!order.ok) {
    throw bad(`formulas across tables: ${order.cycle.join(' -> ')}`);
  }
}

// A formula reading its own field in the item before (`@prev`) reads items computed before: no dependency.
function dependsOn(computed: Computed[], table: string, place: string, reads: readonly Read[]) {
  return reads
    .filter((r) => !(r.origin.kind === 'neighbour' && r.place === place))
    .flatMap((r) => targets(table, r))
    .flatMap((d) => computed.filter((g) => g.table === d.table && overlap(d.steps, g.steps)))
    .map((g) => `${g.table}/${g.place}`);
}

// The fields a read depends on, by table: its place in this row, else the places on its legs (the link it passes, the
// field read there, the link and the sort field of referrers, as the fields they name).
function targets(table: string, r: Read): Target[] {
  if (!r.legs) {
    return r.place ? [{ table, steps: stepsAt(r.place) }] : [];
  }

  return r.legs.flatMap((leg) => legTargets(table, leg));
}

function legTargets(table: string, leg: Leg): Target[] {
  const m = leg.via as Mark | undefined;
  if (!m) {
    return [{ table, steps: stepsAt(leg.place) }];
  }
  if ('to' in m) {
    return [{ table: m.to, steps: stepsAt(leg.place) }];
  }
  const sorted = leg.sortedBy === undefined ? [] : [{ table: m.back, steps: [fieldStep(leg.sortedBy)] }];

  return [{ table: m.back, steps: stepsAt(leg.place) }, { table: m.back, steps: [fieldStep(m.link)] }, ...sorted];
}

function fieldStep(name: string): PathStep {
  return { kind: 'field', name };
}
