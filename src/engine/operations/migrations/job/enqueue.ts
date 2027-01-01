import { EngineError, type Op, type SchemaPatch } from '../../../foundation/types/index.ts';
import { atNode, ordered } from '../../../foundation/schema-model/index.ts';
import { noted } from '../../../versioning/call-context/index.ts';
import type { Ctx, Enqueue } from '../../../runtime/plugin-host/index.ts';
import { BUILTIN, catalog } from '../../../data/tables/index.ts';
import { planChange, type Args } from '../save-plan/change.ts';
import type { RefsOf } from '../save-plan/plan.ts';

// Nothing to change: no job.
export async function migrationToEnqueue(refsOf: RefsOf, ctx: Ctx, args: Args): Promise<Enqueue | undefined> {
  const { ops, targets } = planChange((await catalog(ctx.q, ctx.p)).content, args, refsOf);
  if (!targets.length) {
    return undefined;
  }

  const tables = targets.map((t) => t.uid);
  noted('schema', () => ({ branch: ctx.p.branch, tables, ops: ops.length }));
  if (targets.some((t) => t.name.startsWith(BUILTIN)) && !args.g) {
    throw new EngineError('unsupported', 'a built-in changes by upgrade only');
  }

  return { kind: args.g ? 'upgrade' : 'migrate', tables, args: withOrder(args) };
}

// The job reads its input back from jsonb, which keeps no member order.
function withOrder(a: Args): Args {
  return {
    ...a,
    document: a.document && ordered(a.document),
    patch: a.patch?.map(orderedPatch),
    ops: a.ops?.map(orderedOp),
    documents: a.documents && Object.fromEntries(Object.entries(a.documents).map(([k, d]) => [k, ordered(d)])),
  };
}

function orderedPatch(o: SchemaPatch): SchemaPatch {
  return atNode(o.path) ? { ...o, value: ordered(o.value) } : o;
}

function orderedOp(o: Op): Op {
  return o.op === 'add' ? { ...o, schema: ordered(o.schema) } : o;
}
