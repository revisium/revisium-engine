import type { Ctx, Event } from '../../../runtime/plugin-host/index.ts';
import { uidOf } from '../addresses.ts';
import { isDecided } from '../removal/decided-events.ts';
import { stageRemoval } from './removal.ts';
import type { Hooks, Of } from './types.ts';

export async function before(h: Hooks, ctx: Ctx, e: Event) {
  if (e.kind === 'rows') {
    await beforeRows(h, ctx, e);
  }
  if (e.kind === 'row') {
    await beforeRow(h, ctx, e);
  }
  if (e.kind === 'table') {
    await beforeTable(h, ctx, e);
  }
  if (e.kind === 'schema') {
    await ctx.lock(h.edges.edgesOf(e.nodes).map((f) => `#${f.target}`));
  }
}

async function beforeRows(h: Hooks, ctx: Ctx, e: Of<'rows'>) {
  await ctx.lock(h.edges.targets(e.nodes, e.rows).flatMap((g) => g.ids));
  const readBackwards = (await h.derived.readEdges(ctx)).some((u) => u.back?.table === e.table);
  if (readBackwards) {
    h.old.set(
      e,
      e.before ??
        (await ctx.store.byId(
          (await uidOf(ctx, e.table))!,
          e.rows.map((r) => r.id),
        )),
    );
  }
}

async function beforeRow(h: Hooks, ctx: Ctx, e: Of<'row'>) {
  h.old.set(e, await ctx.store.byId((await uidOf(ctx, e.table))!, [e.id]));
  if (e.to !== null || isDecided(e)) {
    return;
  }
  stageRemoval(h, ctx, { table: e.table, id: e.id, uids: h.old.get(e)!.map((r) => r.uid), of: 'row' });
  const repairs = (await h.edges.into(ctx, e.table)).some((f) => f.on !== 'restrict');
  // No writer in between the repairs and the removal.
  if (repairs) {
    await ctx.lock(null);
  }
  await ctx.lock(
    h.old.get(e)!.map((r) => r.uid),
    true,
  );
}

async function beforeTable(h: Hooks, ctx: Ctx, e: Of<'table'>) {
  if (e.to === null) {
    h.dropped.set(
      e,
      (await ctx.tables()).find((t) => t.name === e.table)!,
    );
  }
  await ctx.lock(
    [e.table, e.to].flatMap((x) => (x === null ? [] : [`#${x}`])),
    true,
  );
}
