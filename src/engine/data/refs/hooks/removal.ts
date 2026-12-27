import { EngineError, type Backlink } from '../../../foundation/types/types.ts';
import { seq, uniq } from '../../../foundation/kit/data.ts';
import { format } from '../../../foundation/schema-model/tree.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Edge } from '../edges.ts';
import { repair } from '../repair.ts';
import type { Hooks } from './types.ts';

// Referring rows a removal repairs in its call (API.md, Limits).
const REPAIRS = 500;

// A removed row, table or field: `uids`, the identities its referrers hold.
type Removal = { table: string; id: string; uids: string[] };

// The surviving referrers (rows removed with it are gone already): restrict refuses naming them; clear and remove-item
// patch each referring row once, through the write path, so it is validated whole and its formulas follow.
export async function repairReferrers({ edges, write }: Pick<Hooks, 'edges' | 'write'>, ctx: Ctx, removal: Removal) {
  const es = await edges.into(ctx, removal.table);
  const left = (await seq(removal.uids, (u) => ctx.store.referrers(es, u, undefined, REPAIRS + 1))).flat();
  refuseRestricted(removal, es, left);
  if (left.length > REPAIRS) {
    throw await tooManyToRepair(ctx, removal, es);
  }
  const holds = (v: any) => removal.uids.includes(v) || removal.uids.includes(v?.row);
  const tables = await ctx.tables();
  for (const name of new Set(left.map((b) => b.table))) {
    const ids = left.filter((b) => b.table === name).map((b) => b.id);
    const rows = await ctx.store.byId(tables.find((t) => t.name === name)!.uid, ids);
    const fix = (data: unknown) => es.filter((f) => f.table === name).reduce(repair(holds), data);
    await write(ctx, [{ name, rows: rows.map((r) => ({ id: r.id, uid: r.uid, data: fix(r.data) })) }]);
  }
}

function refuseRestricted(removal: Removal, es: Edge[], left: Backlink[]) {
  const restricts = (b: Backlink) =>
    es.some((f) => f.table === b.table && f.path === format(b.path) && f.on === 'restrict');
  const stuck = left.filter(restricts);
  if (stuck.length) {
    throw new EngineError(
      'in_use',
      `${removal.table}/${removal.id} is linked`,
      uniq(stuck.map((b) => ({ table: b.table, id: b.id }))),
    );
  }
}

async function tooManyToRepair(ctx: Ctx, removal: Removal, es: Edge[]) {
  const rows = (await ctx.store.counts(es, removal.uids[0])).reduce((n, c) => n + c.rows, 0);
  return new EngineError('too_large', `${removal.table}/${removal.id}: ${rows} rows to repair, over ${REPAIRS}`);
}
