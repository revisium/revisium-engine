import type { SchemaPatch } from '../../../foundation/types/index.ts';
import type { Ctx, Plugin, Table } from '../../../runtime/plugin-host/index.ts';
import { encodeNames, type Edges } from '../../refs/index.ts';
import { keysOf, skeleton, valueAt } from './pointers.ts';
import { refuseOp, shapeOf } from './refusals.ts';
import type { Planned } from './types.ts';

// A JSON Patch planned once against a table: every op checked (refusals.ts), then every value encoded as a put encodes
// it (names → rows).
export async function plan(
  engine: { plugins: Plugin[]; edges: Edges },
  ctx: Ctx,
  t: Table,
  ops: SchemaPatch[],
): Promise<Planned> {
  const shape = shapeOf(engine, t);
  for (const o of ops) {
    refuseOp(shape, o);
  }
  const valued = ops.filter((o) => 'value' in o);
  const rows = valued.length ? await encodedValues(engine.edges, ctx, t, valued) : []; // no await without values

  return {
    table: t.name,
    patch: ops.map((o) => ('value' in o ? { ...o, value: valueAt(rows[valued.indexOf(o)].data, keysOf(o.path)) } : o)),
    fields: shape.edges.flatMap((e) => (e.of ? [[e.of, e.keys]] : [])),
  };
}

// Each value as a row holding only it, encoded.
async function encodedValues(edges: Edges, ctx: Ctx, t: Table, valued: SchemaPatch[]) {
  const [{ rows }] = await encodeNames(edges, ctx, [
    { t, rows: valued.map((o, i) => ({ id: `patch:${i}`, data: skeleton(keysOf(o.path), o.value) })) },
  ]);

  return rows;
}
