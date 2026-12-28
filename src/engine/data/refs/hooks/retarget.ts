import { rewith } from '../../../foundation/schema-model/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { catalog } from '../../tables/index.ts';
import type { Edges } from '../edges.ts';

// Links name tables: every catalog document (a table's, a definition's, used or not) is rewritten where one does.
export async function retargetLinks(edges: Edges, ctx: Ctx, rename: { from: string; to: string }) {
  const renamed = (to: string) => (to === rename.from ? rename.to : to);
  const retarget = (raw: object) =>
    rewith(raw, edges.kinds.get('value') ?? [], (a) => ({
      ...a,
      to: Array.isArray(a.to) ? a.to.map(renamed) : renamed(a.to),
    }));
  for (const r of (await catalog(ctx.q, ctx.p)).content) {
    if (JSON.stringify(retarget(r.data.schema)) !== JSON.stringify(r.data.schema)) {
      await ctx.setSchema(r.id, retarget);
    }
  }
}
