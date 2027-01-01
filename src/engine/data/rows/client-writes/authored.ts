import type { Put } from '../../../foundation/db/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Compiled } from '../../tables/index.ts';
import { encodeNames } from '../../refs/index.ts';
import type { Uses } from '../types.ts';

type Unwritten = Map<string, Put & { uid: string; tbl: string }>;

// Rows authored by a client, of one or more tables, as one unit: names encoded against the batch and the store, every
// table prepared (a formula's forward read sees the batch's rows) and staged, then every table verified (its dependants,
// batch rows too, recomputed on the complete state). Returns the rows written, per table, with their uids.
export async function writeAuthored(
  { schemas, edges, path }: Pick<Uses, 'schemas' | 'edges' | 'path'>,
  ctx: Ctx,
  parts: { table: string; rows: Put[] }[],
) {
  const ts = await Promise.all(parts.map((x) => schemas.table(ctx.q, ctx.p, x.table)));
  const out = await encodeNames(
    edges,
    ctx,
    ts.map((t, i) => ({ t, rows: parts[i].rows })),
  );
  const view = withUnwritten(ctx, unwrittenOf(out));
  await path.write(
    ctx,
    out.map(({ t, rows }) => ({ name: t.name, t, rows })),
    { view },
  );

  return out;
}

const unwrittenOf = (out: { t: Compiled; rows: Put[] }[]): Unwritten =>
  new Map(out.flatMap(({ t, rows }) => rows.map((r) => [r.uid!, { ...r, uid: r.uid!, tbl: t.uid }])));

// The context plugins prepare a batch in: its rows not yet written are read by uid as if stored.
const withUnwritten = (ctx: Ctx, unwritten: Unwritten): Ctx => ({
  ...ctx,
  store: {
    ...ctx.store,
    byUid: async (us: string[]) => [
      ...us.flatMap((u) => unwritten.get(u) ?? []),
      ...(await ctx.store.byUid(us.filter((u) => !unwritten.has(u)))),
    ],
  },
});
