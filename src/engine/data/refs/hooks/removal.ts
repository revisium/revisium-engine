import { EngineError, type Backlink } from '../../../foundation/types/types.ts';
import { seq, uniq } from '../../../foundation/kit/data.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Edge } from '../edges.ts';
import { repair } from '../repair.ts';
import type { Hooks } from './types.ts';

// Referring rows a removal repairs in its call (API.md, Limits).
const REPAIRS = 500;

const PAGE = REPAIRS + 1;

// A removed row, table or field: `uids`, the identities its referrers hold.
type Removal = { table: string; id: string; uids: string[] };

// The surviving referrers (rows removed with it are gone already): restrict refuses naming them; clear and remove-item
// patch each referring row once, through the write path, so it is validated whole and its formulas follow.
export async function repairReferrers({ edges, write }: Pick<Hooks, 'edges' | 'write'>, ctx: Ctx, removal: Removal) {
  const es = await edges.into(ctx, removal.table);
  await refuseRestricted(
    ctx,
    removal,
    es.filter((f) => f.on === 'restrict'),
  );
  const { left, rows } = await referringRows(ctx, es, removal.uids);
  if (rows > REPAIRS) {
    throw new EngineError('too_large', `${removal.table}/${removal.id}: ${rows} rows to repair, over ${REPAIRS}`);
  }
  const holds = (v: any) => removal.uids.includes(v) || removal.uids.includes(v?.row);
  const tables = await ctx.tables();
  for (const name of new Set(left.map((b) => b.table))) {
    const ids = left.filter((b) => b.table === name).map((b) => b.id);
    const found = await ctx.store.byId(tables.find((t) => t.name === name)!.uid, ids);
    const fix = (data: unknown) => es.filter((f) => f.table === name).reduce(repair(holds), data);
    await write(ctx, [{ name, rows: found.map((r) => ({ id: r.id, uid: r.uid, data: fix(r.data) })) }]);
  }
}

async function refuseRestricted(ctx: Ctx, removal: Removal, restricting: Edge[]) {
  if (!restricting.length) {
    return;
  }
  const by = (await seq(removal.uids, (u) => ctx.store.referrers(restricting, u, undefined, PAGE))).flat();
  if (by.length) {
    throw new EngineError(
      'in_use',
      `${removal.table}/${removal.id} is linked`,
      uniq(by.map((b) => ({ table: b.table, id: b.id }))),
    );
  }
}

// Every referrer of the removed uids, page by page: the distinct rows holding them, counted to the end so a refusal
// names their number, and their references while the rows are within the cap.
async function referringRows(ctx: Ctx, es: Edge[], uids: string[]) {
  const left: Backlink[] = [];
  const holders = new Set<string>();
  for (const u of uids) {
    let after: Backlink | undefined;
    do {
      const page = await ctx.store.referrers(es, u, after, PAGE);
      page.forEach((b) => holders.add(`${b.table}\0${b.id}`));
      if (holders.size <= REPAIRS) {
        left.push(...page);
      }
      after = page.length === PAGE ? page.at(-1) : undefined;
    } while (after);
  }

  return { left, rows: holders.size };
}
