import { rewith } from '../../../foundation/schema-model/index.ts';
import type { Ctx, Event, Moved, Plugin } from '../../../runtime/plugin-host/index.ts';
import type { Edges } from '../edges.ts';
import { after } from './after.ts';
import { before } from './before.ts';
import { checkPartial } from './partial.ts';
import type { Hooks, Propagation, Write } from './types.ts';

export function integrity(edges: Edges, write: Write, derived: Propagation) {
  const h: Hooks = { edges, write, derived, old: new WeakMap(), dropped: new WeakMap(), removals: new WeakMap() };
  return {
    keyword: '',
    prepare: async (_: Ctx, e: Event) => renameMovedOf(edges, e),
    before: (ctx: Ctx, e: Event) => before(h, ctx, e),
    after: (ctx: Ctx, e: Event) => after(h, ctx, e),
    checkPartial: (ctx: Ctx, moved: Moved[], other: Ctx) => checkPartial(edges, ctx, moved, other),
  } as Plugin;
}

// A move of a top-level field renames the `of` of every field reference that names it, in the same step.
function renameMovedOf(edges: Edges, e: Event) {
  if (e.kind !== 'schema') {
    return;
  }
  for (const o of e.ops ?? []) {
    const topLevelMove = o.op === 'move' && o.path.length === 1 && o.to.length === 1;
    if (!topLevelMove) {
      continue;
    }
    e.schema = rewith(e.schema, edges.kinds.get('field') ?? [], (a) =>
      a.of === o.path[0] ? { ...a, of: o.to[0] } : a,
    );
  }
}
