// The row API: a JSON Patch planned once against a table (targets checked, values encoded as a put encodes
// them), and its change of one stored row (the bulk job's `change`, kinds.ts; also run inline). A patch applies to the
// row as stored: a link the patch does not touch keeps its row.
import { isDeepStrictEqual as same } from 'node:util';
import { EngineError, type SchemaPatch } from '../../foundation/types/types.ts';
import { map, OPS, patch, under } from '../../foundation/kit/data.ts';
import type { Ctx, Plugin, Table } from '../../runtime/plugin-host/plugin.ts';
import type { Edges } from '../refs/edges.ts';
import { encodeNames } from '../refs/encode.ts';
import type { Node } from '../../foundation/schema-model/tree.ts';
import { projected } from '../../foundation/schema-model/stored.ts';

type Planned = { table: string; patch: SchemaPatch[]; fields: [string, string[]][] };

// A pointer's schema path: an array index or '-' is '*' (an object key that is a number too: a limit, its value is not encoded).
const keysOf = (ptr: string) =>
  ptr
    .split('/')
    .slice(1)
    .map((k) => (/^(\d+|-)$/.test(k) ? '*' : k.replaceAll('~1', '/').replaceAll('~0', '~')));
const holds = (d: unknown, k: string[]) => {
  let n = false;
  map(d, k, (v) => ((n ||= v != null), v));
  return n;
}; // a value at a path ('*' = any item)
const skeleton = (k: string[], v: unknown) => k.reduceRight((x: unknown, s) => (s === '*' ? [x] : { [s]: x }), v); // a row holding only `v` at `k`

// Refused (unsupported, naming the operation): an op other than add, remove, replace, move; a target at or below a computed
// field (formula, system); a place below a pair {table, row}; a move of a subtree that holds or sits in a reference, file
// or system field; a value holding a field reference. Every value is encoded (names → rows).
export async function plan(
  engine: { plugins: Plugin[]; edges: Edges },
  ctx: Ctx,
  t: Table,
  ops: SchemaPatch[],
): Promise<Planned> {
  const ns = t.nodes.filter((n) => n.path);
  const keyed = (n: Node, derived: boolean) =>
    engine.plugins.some((p) => !!p.derived === derived && p.keyword in n.schema);
  const sys = (n: Node) => projected(t.nodes, n);
  const around = (k: string[]) => ns.filter((n) => under(k, n.path!) || under(n.path!, k));
  const edges = engine.edges.edgesOf(t.nodes);
  const computed = (n: Node) => sys(n) || keyed(n, true);
  const carried = (n: Node) => sys(n) || keyed(n, false); // a reference, file or system field
  const belowPair = (x: string[]) => (engine.edges.pairOf(t.nodes, x)?.length ?? Infinity) < x.length;
  for (const o of ops) {
    const k = keysOf(o.path ?? '');
    const f = typeof o.from === 'string' ? keysOf(o.from) : undefined;
    const refuse = (why: string) => {
      throw new EngineError('unsupported', `patch ${o.op} ${o.path}: ${why}`, [{ table: t.name }]);
    };
    if (!OPS.includes(o.op)) refuse(`only ${OPS.join(', ')}`);
    const targets = o.op === 'move' && f ? [k, f] : [k];
    const intoComputed = targets.some((x) => ns.some((n) => under(x, n.path!) && computed(n)));
    if (intoComputed) refuse('a computed field (formula or system)');
    if ([k, f].some((x) => x && belowPair(x))) refuse('a pair {table, row} is set whole');
    const movesCarried = o.op === 'move' && [k, f ?? []].some((x) => around(x).some(carried));
    if (movesCarried) refuse('it moves a reference, file or system field');
    const valueHoldsFieldReference =
      'value' in o && edges.some((e) => e.of && under(e.keys, k) && holds(skeleton(k, o.value), e.keys));
    if (valueHoldsFieldReference) refuse('a value holding a field reference: use put');
  }
  const valued = ops.filter((o) => 'value' in o);
  const [{ rows }] = valued.length
    ? await encodeNames(engine.edges, ctx, [
        { t, rows: valued.map((o, i) => ({ id: `patch:${i}`, data: skeleton(keysOf(o.path), o.value) })) },
      ])
    : [{ rows: [] }];
  const at = (d: any, k: string[]) => k.reduce((x, s) => x?.[s === '*' ? 0 : s], d);
  return {
    table: t.name,
    patch: ops.map((o) => ('value' in o ? { ...o, value: at(rows[valued.indexOf(o)].data, keysOf(o.path)) } : o)),
    fields: edges.flatMap((e) => (e.of ? [[e.of, e.keys]] : [])),
  };
}

// A planned patch on a stored row; an operation that fails refuses it (invalid_data, naming the row). A change of the field
// that names the table of field references is refused while the row holds one (their stored addresses would not follow).
export function change<R extends { id: string; data: unknown }>(p: Planned, r: R): R {
  const data = patch(r.data, p.patch, `patch of ${p.table}/${r.id}`, [{ table: p.table, id: r.id }]);
  const retargets = ([of, k]: [string, string[]]) => !same((r.data as any)?.[of], data?.[of]) && holds(data, k);
  if (p.fields.some(retargets))
    throw new EngineError(
      'unsupported',
      `patch of ${p.table}/${r.id}: it changes the table its field references name; put the row whole`,
      [{ table: p.table, id: r.id }],
    );
  return { ...r, data };
}
