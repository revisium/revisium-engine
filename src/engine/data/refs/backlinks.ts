import type { Backlink, LinkFrom, Paging, Path } from '../../foundation/types/index.ts';
import type { Ctx } from '../../runtime/plugin-host/index.ts';
import { FIELDS, TABLES, fieldKey, fieldsOf, uidOf } from './addresses.ts';
import type { Edges } from './edges.ts';
import { readable } from './readable.ts';

type RowAt = { table: string; id: string };

export async function referrers(edges: Edges, ctx: Ctx, row: RowAt, { after, limit = 100 }: Paging<Backlink> = {}) {
  const [target] = await ctx.store.byId((await uidOf(ctx, row.table)) ?? '', [row.id]);
  if (!target) {
    return [];
  }

  return ctx.store.referrers(await edges.into(ctx, row.table), target.uid, after, limit);
}

export async function counts(edges: Edges, ctx: Ctx, row: RowAt, upTo?: number) {
  const [target] = await ctx.store.byId((await uidOf(ctx, row.table)) ?? '', [row.id]);
  const cap = upTo === undefined ? undefined : upTo + 1;
  if (!target) {
    return [];
  }

  return (await ctx.store.counts(await edges.into(ctx, row.table), target.uid, cap)).filter((c) => c.rows);
}

export async function references(
  edges: Edges,
  ctx: Ctx,
  of: { table: string; field?: Path },
  page: Paging<Backlink> = {},
) {
  if (of.field === undefined) {
    return referrers(edges, ctx, { table: TABLES, id: of.table }, page);
  }
  const into = await edges.into(ctx, FIELDS);
  const key = fieldKey(of.table, of.field);
  const field = (await fieldsOf(ctx, await ctx.tables())).find((f) => f.key === key);
  return ctx.store.referrers(into, field?.addr ?? '', page.after, page.limit);
}

export async function linksFrom(edges: Edges, ctx: Ctx, row: RowAt) {
  const t = (await ctx.tables()).find((x) => x.name === row.table);
  const out: LinkFrom[] = [];
  if (!t) {
    return out;
  }
  const [shown] = await readable(edges, ctx, t.nodes, await ctx.store.byId(t.uid, [row.id]));
  if (shown) {
    edges.each(t.nodes, shown.data, (v, _, to, at) => out.push({ path: at, table: to, id: v }));
  }

  return out;
}
