import { isDeepStrictEqual as same } from 'node:util';
import type { LogOp, Path } from '../../foundation/types/types.ts';
import type { Point } from '../../foundation/db/index.ts';
import { ID, expanded, fields, type Node } from '../../foundation/schema-model/tree.ts';
import type { Ctx, Plugin } from '../../runtime/plugin-host/index.ts';
import type { Schemas } from '../../data/tables/catalog.ts';
import type { Edges } from '../../data/refs/edges.ts';
import { unitIn } from '../changes/index.ts';
import type { Rules } from './plan/planning.ts';

// The node trees of each table in the target's Draft before the merge, and at the source point.
export type Trees = { before: Map<string, Node[]>; source: Map<string, Node[]> };

export async function treesOf(schemas: Schemas, ctx: Ctx, theirs: Point): Promise<Trees> {
  const before = new Map((await ctx.tables()).map((t) => [t.uid, t.nodes]));
  const source = new Map((await schemas.tables(ctx.q, theirs)).map((t) => [t.uid, t.nodes]));
  return { before, source };
}

// What the plan asks of the schemas, answered from the plugins' keywords and the trees.
export function rulesOf(engine: { plugins: Plugin[]; schemas: Schemas; edges: Edges }, trees: Trees): Rules {
  const computed = engine.plugins.filter((p) => p.derived).map((p) => p.keyword);
  const frozen = (m: LogOp) => expanded((m as { was?: object }).was ?? {}, engine.schemas.kinds);
  const holdsFrozen = (n: Node, m: LogOp) =>
    n.schema[ID] === m.id && computed.some((k) => same(n.schema[k], frozen(m)[k]));
  return {
    derived: (tbl, src) =>
      computed.flatMap((k) => fields((src ? trees.source : trees.before).get(tbl) ?? [], k).map((f) => f.keys)),
    unit: (tbl: string, path: Path) => unitIn(engine.edges, trees.before.get(tbl) ?? [])(path),
    kept: (tbl, m) => !!trees.before.get(tbl)?.some((n) => holdsFrozen(n, m)),
    refsFrom: engine.schemas.refsOf,
  };
}
