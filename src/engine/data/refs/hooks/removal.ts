import { EngineError, type Backlink } from '../../../foundation/types/index.ts';
import { seq, uniq } from '../../../foundation/kit/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Edge } from '../edges.ts';
import { repair } from '../repair.ts';
import type { Hooks, Removal, Removals } from './types.ts';

// Referring rows the removals of one write repair (API.md, Limits).
const REPAIRS = 500;

const PAGE = REPAIRS + 1;

type Uses = Pick<Hooks, 'edges' | 'write' | 'removals'>;

type Target = { removal: Removal; es: Edge[] };

// A row staged for removal by a write, checked with the write's other removals at the first one verified; a write
// after a checked one starts afresh.
export function stageRemoval({ removals }: Pick<Hooks, 'removals'>, ctx: Ctx, removal: Removal) {
  const write = removals.get(ctx);
  if (!write || write.checked) {
    removals.set(ctx, { staged: [removal], referrers: new Map(), holders: new Set(), checked: false });
    return;
  }
  write.staged.push(removal);
}

// The surviving referrers (rows removed with it are gone already): restrict refuses naming them; clear and remove-item
// patch each referring row once, through the write path, so it is validated whole and its formulas follow.
export async function repairReferrers({ edges, write, removals }: Uses, ctx: Ctx, removal: Removal) {
  const checked = await checkedWrite(edges, removals, ctx, removal);
  const es = await edges.into(ctx, removal.table);
  const left = removal.uids.flatMap((u) => checked.referrers.get(u) ?? []);
  const holds = (v: any) => removal.uids.includes(v) || removal.uids.includes(v?.row);
  const tables = await ctx.tables();
  for (const name of new Set(left.map((b) => b.table))) {
    const ids = left.filter((b) => b.table === name).map((b) => b.id);
    const found = await ctx.store.byId(tables.find((t) => t.name === name)!.uid, ids);
    const fix = (data: unknown) => es.filter((f) => f.table === name).reduce(repair(holds), data);
    await write(ctx, [{ name, rows: found.map((r) => ({ id: r.id, uid: r.uid, data: fix(r.data) })) }]);
  }
}

// The write this removal belongs to, its removals checked: the one checked already when it knows the removal, else
// the one staged (a table or field removal has none) with this removal.
async function checkedWrite(edges: Hooks['edges'], removals: Hooks['removals'], ctx: Ctx, removal: Removal) {
  const write = removals.get(ctx);
  if (write?.checked && removal.uids.every((u) => write.referrers.has(u))) {
    return write;
  }
  const staged = write && !write.checked ? await stillGone(ctx, write.staged, removal) : [];
  const fresh: Removals = { staged: [], referrers: new Map(), holders: new Set(), checked: true };
  removals.set(ctx, fresh);
  await checkRemovals(edges, ctx, fresh, [...staged, removal]);

  return fresh;
}

// A staged removal whose rows are still there was rolled back (to a savepoint) before its write was verified.
async function stillGone(ctx: Ctx, staged: Removal[], removal: Removal) {
  const others = staged.filter((r) => r.uids.some((u) => !removal.uids.includes(u)));
  if (!others.length) {
    return [];
  }
  const found = await ctx.store.byUid(others.flatMap((r) => r.uids));
  const there = new Set(found.filter((r) => r.id !== null).map((r) => r.uid));

  return others.filter((r) => !r.uids.some((u) => there.has(u)));
}

// Every removal not checked yet: restrict across all of them first, then the rows to repair counted across the write.
async function checkRemovals(edges: Hooks['edges'], ctx: Ctx, checked: Removals, removals: Removal[]) {
  const targets: Target[] = [];
  for (const removal of removals.filter((r) => r.uids.some((u) => !checked.referrers.has(u)))) {
    targets.push({ removal, es: await edges.into(ctx, removal.table) });
  }
  for (const { removal, es } of targets) {
    await refuseRestricted(
      ctx,
      removal,
      es.filter((f) => f.on === 'restrict'),
    );
  }
  for (const { removal, es } of targets) {
    await countReferringRows(ctx, checked, es, removal.uids);
  }
  if (checked.holders.size > REPAIRS) {
    const { table, id } = targets[0].removal;
    throw new EngineError('too_large', `${table}/${id}: ${checked.holders.size} rows to repair, over ${REPAIRS}`);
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

// The referrers of each uid not counted yet, page by page: the distinct rows holding them, counted to the end so a
// refusal names their number, and their references while the rows are within the cap.
async function countReferringRows(ctx: Ctx, checked: Removals, es: Edge[], uids: string[]) {
  for (const u of uids.filter((x) => !checked.referrers.has(x))) {
    const left: Backlink[] = [];
    let after: Backlink | undefined;
    do {
      const page = await ctx.store.referrers(es, u, after, PAGE);
      page.forEach((b) => checked.holders.add(`${b.table}\0${b.id}`));
      if (checked.holders.size <= REPAIRS) {
        left.push(...page);
      }
      after = page.length === PAGE ? page.at(-1) : undefined;
    } while (after);
    checked.referrers.set(u, left);
  }
}
