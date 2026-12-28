import type { Backlink } from '../../../foundation/types/index.ts';
import { seq } from '../../../foundation/kit/index.ts';
import { FIELDS, TABLES } from '../addresses.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Edge } from '../edges.ts';
import { PAGE, REPAIRS } from '../cap.ts';
import { linkedRefusal, tooManyRepairs } from '../refusals.ts';
import { heldIn, writeRepaired } from '../repaired.ts';
import type { Hooks, Removal, Removals } from './types.ts';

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
  await writeRepaired(write, ctx, left, { es, holds: heldIn(removal.uids) });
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
    throw tooManyRepairs(targets[0].removal, checked.holders.size);
  }
}

async function refuseRestricted(ctx: Ctx, removal: Removal, restricting: Edge[]) {
  if (!restricting.length) {
    return;
  }
  const by = await linkedBy(ctx, removal, restricting);
  if (by.length) {
    throw linkedRefusal(removal, by);
  }
}

// A row removal reads the referrers of its first `PAGE` linked rows (no read past them); a table or field removal
// every one's.
async function linkedBy(ctx: Ctx, removal: Removal, restricting: Edge[]) {
  if (removal.table === FIELDS || removal.table === TABLES) {
    return (await seq(removal.uids, (u) => ctx.store.referrers(restricting, u, undefined, PAGE))).flat();
  }

  return firstLinked(ctx, removal.uids, restricting);
}

// The referrers of the first `PAGE` linked rows, in their order; no read past them.
async function firstLinked(ctx: Ctx, uids: string[], restricting: Edge[]) {
  const by: Backlink[] = [];
  let linked = 0;
  for (const u of uids) {
    if (linked === PAGE) {
      break;
    }
    const page = await ctx.store.referrers(restricting, u, undefined, PAGE);
    linked += page.length ? 1 : 0;
    by.push(...page);
  }

  return by;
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
