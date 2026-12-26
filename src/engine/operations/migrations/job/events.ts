import type { LogOp, Op } from '../../../foundation/types/types.ts';
import type { Node, Refs } from '../../../foundation/schema-model/tree.ts';
import type { Job } from '../../../runtime/jobs/index.ts';
import type { Ctx, Event } from '../../../runtime/plugin-host/plugin.ts';
import type { Schemas } from '../../../data/tables/catalog.ts';
import type { WritePath } from '../../../data/rows/write.ts';

type Uses = { schemas: Schemas; path: WritePath };

type Tables = Awaited<ReturnType<Schemas['tables']>>;

type Tree = { schema: object; nodes: Node[] };

export type EventTarget = { name: string; uid: string; schema: object; ops?: LogOp[] };

// `after` hooks verify them: the trees as staged at G, `was` as at the Draft.
export async function schemaEvents(engine: Uses, ctx: Ctx, job: Job, targets: EventTarget[]): Promise<void> {
  const was = await engine.schemas.tables(ctx.q, { branch: job.branch, rev: job.base });
  const now = await engine.schemas.tables(ctx.q, ctx.p);
  const refs = await engine.schemas.refsAt(ctx.q, ctx.p);
  for (const t of targets) {
    const tree = now.find((x) => x.uid === t.uid) ?? definitionTree(engine.schemas, t, refs);
    await engine.path.around(ctx, schemaEvent(t, tree, was), async () => {});
  }
}

function definitionTree(schemas: Schemas, t: EventTarget, refs: Refs): Tree {
  const tree = schemas.treeOf(t.schema, refs, undefined, t.name);
  return { schema: tree.resolved, nodes: tree.nodes };
}

function schemaEvent(t: EventTarget, tree: Tree, was: Tables): Event {
  return {
    kind: 'schema',
    table: t.name,
    schema: tree.schema,
    nodes: tree.nodes,
    ops: t.ops as Op[],
    was: was.find((x) => x.uid === t.uid)?.nodes,
  };
}
