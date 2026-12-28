import { EngineError, type SchemaPatch } from '../../../foundation/types/types.ts';
import { OPS, under } from '../../../foundation/kit/data.ts';
import type { Node } from '../../../foundation/schema-model/tree.ts';
import { projected } from '../../../foundation/schema-model/stored.ts';
import type { Plugin, Table } from '../../../runtime/plugin-host/index.ts';
import type { Edges } from '../../refs/index.ts';
import { holds, keysOf, skeleton } from './pointers.ts';

// What a patch op is checked against: the table's fields, which are computed or carried, and its references.
type Shape = {
  t: Table;
  fields: Node[];
  edges: ReturnType<Edges['edgesOf']>;
  computed(n: Node): boolean;
  carried(n: Node): boolean; // a reference, file or system field
  belowPair(x: string[]): boolean;
};

export function shapeOf(engine: { plugins: Plugin[]; edges: Edges }, t: Table): Shape {
  const keyed = (n: Node, derived: boolean) =>
    engine.plugins.some((p) => !!p.derived === derived && p.keyword in n.schema);
  const sys = (n: Node) => projected(t.nodes, n);

  return {
    t,
    fields: t.nodes.filter((n) => n.path),
    edges: engine.edges.edgesOf(t.nodes),
    computed: (n) => sys(n) || keyed(n, true),
    carried: (n) => sys(n) || keyed(n, false),
    belowPair: (x) => (engine.edges.pairOf(t.nodes, x)?.length ?? Infinity) < x.length,
  };
}

// Refused (unsupported, naming the operation): an op other than add, remove, replace, move; a target at or below a
// computed field (formula, system); a place below a pair {table, row}; a move of a subtree that holds or sits in a
// reference, file or system field; a value holding a field reference.
export function refuseOp(shape: Shape, o: SchemaPatch) {
  const k = keysOf(o.path ?? '');
  const f = fromOf(o);
  const refuse = (why: string) => {
    throw new EngineError('unsupported', `patch ${o.op} ${o.path}: ${why}`, [{ table: shape.t.name }]);
  };
  if (!OPS.includes(o.op)) {
    refuse(`only ${OPS.join(', ')}`);
  }
  if (targetsOf(o, k, f).some((x) => shape.fields.some((n) => under(x, n.path!) && shape.computed(n)))) {
    refuse('a computed field (formula or system)');
  }
  if ([k, f].some((x) => x && shape.belowPair(x))) {
    refuse('a pair {table, row} is set whole');
  }
  if (movesCarried(shape, o, [k, f ?? []])) {
    refuse('it moves a reference, file or system field');
  }
  if (valueHoldsFieldReference(shape, o, k)) {
    refuse('a value holding a field reference: use put');
  }
}

const fromOf = (o: SchemaPatch) => (typeof o.from === 'string' ? keysOf(o.from) : undefined);

function targetsOf(o: SchemaPatch, k: string[], f: string[] | undefined) {
  if (o.op === 'move' && f) {
    return [k, f];
  }

  return [k];
}

function movesCarried(shape: Shape, o: SchemaPatch, places: string[][]) {
  const around = (k: string[]) => shape.fields.filter((n) => under(k, n.path!) || under(n.path!, k));

  return o.op === 'move' && places.some((x) => around(x).some(shape.carried));
}

const valueHoldsFieldReference = (shape: Shape, o: SchemaPatch, k: string[]) =>
  'value' in o && shape.edges.some((e) => e.of && under(e.keys, k) && holds(skeleton(k, o.value), e.keys));
