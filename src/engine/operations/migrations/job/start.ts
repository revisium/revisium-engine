import { isDeepStrictEqual as same } from 'node:util';
import type { LogEntry, LogOp, Op } from '../../../foundation/types/types.ts';
import { EMPTY } from '../../../foundation/kit/data.ts';
import { ID, nodes, type Node } from '../../../foundation/schema-model/tree.ts';
import { projected } from '../../../foundation/schema-model/stored.ts';
import type { Point, Q, Stored } from '../../../foundation/db/index.ts';
import type { Job, Pass, Plan } from '../../../runtime/jobs/index.ts';
import type { Ctx, Plugin } from '../../../runtime/plugin-host/index.ts';
import { catalog, kindOf, writeCatalog, type Schemas } from '../../../data/tables/index.ts';
import { catalogRowWithLog } from '../../../versioning/versions/index.ts';
import { convert, type Edges } from '../../../data/refs/index.ts';
import type { WritePath } from '../../../data/rows/write.ts';
import { planChange } from '../front/front.ts';
import type { Target } from '../front/plan.ts';
import { schemaEvents } from './events.ts';
import { markers } from './markers.ts';
import { emptyCounts } from './report.ts';

type Uses = { plugins: Plugin[]; schemas: Schemas; edges: Edges; path: WritePath };

type Tree = { nodes: Node[] };

type Staging = { engine: Uses; ctx: Ctx; cat: Stored[]; targets: Target[]; before: (t: Target) => Node[] | undefined };

export async function startMigration(engine: Uses, ctx: Ctx, job: Job): Promise<Plan> {
  const cat = (await catalog(ctx.q, ctx.p)).content;
  const { ops, targets } = planChange(cat, job.args, engine.schemas.refsOf);
  const was = await engine.schemas.tables(ctx.q, ctx.p);
  const staging: Staging = { engine, ctx, cat, targets, before: (t) => was.find((x) => x.uid === t.uid)?.nodes };
  await prepareSchemas(staging);
  const trees = compiledTrees(staging);
  dropUnstoredAdds(targets, trees);
  await addConversionsAndMarkers(staging, trees, ops.length);
  if (job.args.cast === 'lenient') {
    resolveLenientElse(targets, trees);
  }

  for (const t of targets) {
    await logStep(ctx.q, ctx.p, t, { g: job.args.g ?? String(job.seq), ops: t.ops });
  }

  if (!job.args.defer) {
    await schemaEvents(engine, ctx, job, targets);
  }

  return { targets, ops, changed: emptyCounts(ops.length), failing: [], passes: passesOf(targets) };
}

async function prepareSchemas({ engine, ctx, cat, targets, before }: Staging): Promise<void> {
  for (const t of targets) {
    const was = before(t) ?? nodes(cat.find((r) => r.uid === t.uid)!.data.schema);
    const event = {
      kind: 'schema' as const,
      table: t.name,
      schema: t.schema,
      nodes: nodes(t.schema),
      ops: t.ops as Op[],
      was,
    };
    t.schema = (await engine.path.prepare(ctx, event)).schema;
  }
}

function compiledTrees({ engine, cat, targets }: Staging): Tree[] {
  const staged = targets.map((t) => ({ id: t.name, data: { schema: t.schema } }) as Stored);
  const refs = engine.schemas.refsOf([...cat, ...staged]);
  return targets.map((t) => engine.schemas.treeOf(t.schema, refs, undefined, definitionName(t)));
}

function definitionName(t: Target): string | undefined {
  return kindOf(t.name) === 'def' ? t.name : undefined;
}

// An added system field (or projection-only parent) has nothing to store. Its op leaves the rows' list in place, as a
// table's logged ops are the same list, so neither the job nor a merge's replay writes a value for it.
function dropUnstoredAdds(targets: Target[], trees: Tree[]): void {
  for (const [i, t] of targets.entries()) {
    const unstored = (o: LogOp) =>
      o.op === 'add' &&
      projected(
        trees[i].nodes,
        trees[i].nodes.find((n) => same(n.path, o.path)),
      );
    for (let k = t.rows.length - 1; k >= 0; k--) {
      if (unstored(t.rows[k])) {
        t.rows.splice(k, 1);
        t.src.splice(k, 1);
      }
    }
  }
}

async function addConversionsAndMarkers(staging: Staging, trees: Tree[], inputOps: number): Promise<void> {
  const keywords = staging.engine.plugins.filter((p) => p.derived).map((p) => p.keyword);
  for (const [i, t] of staging.targets.entries()) {
    if (kindOf(t.name) === 'table') {
      const before = staging.before(t)!;
      const marks = markers(keywords, before, trees[i].nodes);
      const conversions = await convert(
        staging.engine.edges,
        staging.ctx,
        { was: before, now: trees[i].nodes },
        t.rows,
      );
      t.rows.push(...conversions, ...marks);
      t.src.push(...conversions.map(() => -1), ...marks.map(() => inputOps));
    }
  }
}

// A lenient cast stores its resolved `else`: the node's default when it has the new type, else the type's empty value.
function resolveLenientElse(targets: Target[], trees: Tree[]): void {
  for (const [i, t] of targets.entries()) {
    for (const o of new Set([...t.ops, ...t.rows])) {
      if (o.op === 'cast' && !('else' in o)) {
        const fallback = trees[i].nodes.find((n) => n.schema[ID] === o.id)?.schema.default;
        o.else = typeof fallback === o.to ? fallback : EMPTY[o.to];
      }
    }
  }
}

async function logStep(q: Q, p: Point, target: Target, entry: LogEntry): Promise<void> {
  const r = await catalogRowWithLog(q, p, target.name);
  const step = { ...entry, ops: entry.ops.map(withoutTargetName) };
  await writeCatalog(q, p, [{ id: target.name, data: { schema: target.schema, log: [...(r?.data.log ?? []), step] } }]);
}

function withoutTargetName({ table: _, definition: __, ...o }: LogOp & { table?: string; definition?: string }): LogOp {
  return o as LogOp;
}

function passesOf(targets: Target[]): Pass[] {
  const tables = targets.filter((t) => kindOf(t.name) === 'table').map((t) => ({ tbl: t.uid, name: t.name }));
  return [...tables.map((t) => ({ ...t, step: 'transform' })), ...tables.map((t) => ({ ...t, step: 'derive' }))];
}
