import type { Ctx } from '../../runtime/plugin-host/index.ts';
import { later } from '../../runtime/generations/index.ts';
import { dependants } from './dependants.ts';
import { readEdges, uidByName } from './edges.ts';
import { readers } from './readers.ts';
import type { Deriving, Due, Source } from './types.ts';

export const PROBE = 500; // dependants handled in the writing transaction; more = a job

// Dependants of changed rows, recomputed through the write path (up to PROBE found; more: their table, by a recompute
// job). `names`: only the reads that observe ids (a rename).
export async function propagate(d: Deriving, ctx: Ctx, source: Source, names = false) {
  const all = await readEdges(d.plugins, ctx);
  const edges = names ? all.filter((u) => u.name) : all;
  const uidOf = uidByName(edges.length ? await ctx.tables() : []);
  for (const [name, ids] of await dependants(d.plugins, ctx, source, { cap: PROBE + 1, edges })) {
    const stale = [...readers(edges, name)].map(uidOf);
    await recompute(d, ctx, { name, uids: ids && [...ids], stale });
  }
}

// Rewritten through the write path now (written when they change), or by a recompute job; in a job, before its
// switch.
async function recompute({ write, lookup }: Deriving, ctx: Ctx, { name, uids, stale }: Due) {
  const t = await lookup.table(ctx.q, ctx.p, name);
  if (ctx.job) {
    await later(ctx.q, ctx.job.id, ctx.p, { tbl: t.uid, uids });
    return;
  }
  if (!uids) {
    await ctx.enqueue({ kind: 'recompute', key: name, tables: stale, args: { table: name } });
    return;
  }
  const rows = (await ctx.store.byUid(uids)).filter((r) => r.tbl === t.uid);
  await write(ctx, [{ name, rows, was: rows }]);
}
