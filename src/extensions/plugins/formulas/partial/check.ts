import { isDeepStrictEqual as same } from 'node:util';
import type { RowDocument } from '@revisium/formula';
import { EngineError, type Select } from '../../../../engine/foundation/types/index.ts';
import { FIRST_N, type Ctx, type Moved, type Table } from '../../../contract.ts';
import { compile } from '../compile/compile.ts';
import { graph } from '../compile/graph.ts';
import { tableOf, worldOf, type World } from '../model/tables-at-point.ts';
import { computed } from '../rows/compute.ts';
import { evaluated } from '../rows/evaluate.ts';
import { differing } from './differ.ts';

type Found = Awaited<ReturnType<Ctx['store']['byUid']>>[number];
type Touched = { uid: string; tbl: string; id: string; data: unknown };

// One check: the two sides, the table names by uid, the moved rows (by uid) and the rows to select too, in the order
// they are found.
type Check = { ctx: Ctx; other: Ctx; w: World; names: Map<string, string>; moved: Set<string>; add: Select[] };

// After a partial commit (ctx.p = R; other = the Draft) or revert (ctx.p = the Draft; other = Head): every row whose
// formulas read a moved row (as it is on either side, or was before: membership it left), and every moved row with such
// formulas, must hold what it computes, data and note. A moved row names the rows it reads that differ, else itself.
export async function checkPartial(ctx: Ctx, moved: Moved[], other: Ctx) {
  const w = await worldOf(ctx);
  const uses = graph(w).uses;
  if (!uses.length) {
    return;
  }
  const uids = moved.filter((m) => m.id !== null || m.was !== null).map((m) => m.uid);
  const touched = await touchedRows(ctx, other, moved, uids);
  const names = new Map(w.ts.map((t) => [t.uid, t.name]));
  const check: Check = { ctx, other, w, names, moved: new Set(uids), add: [] };
  for (const t of w.ts) {
    const reads = uses.some((u) => u.table === t.name);
    await checkTable(
      check,
      t,
      reads,
      touched.filter((r) => r.tbl === t.uid),
    );
  }
  refuseUnselected(check.add);
}

async function touchedRows(ctx: Ctx, other: Ctx, moved: Moved[], uids: string[]): Promise<Touched[]> {
  const was = moved.flatMap((m) =>
    (m.data ?? []).map((data) => ({ uid: m.uid, tbl: m.tbl, id: (m.id ?? m.was)!, data })),
  );

  return [...(await ctx.store.byUid(uids)), ...(await other.store.byUid(uids)), ...was];
}

// The moved rows of a table that has formulas reading outside the row, and the dependants of all its moved rows.
async function checkTable(check: Check, t: Table, reads: boolean, mine: Touched[]) {
  const ids = new Set(reads ? mine.map((r) => r.uid) : []);
  const deps = mine.length ? await check.ctx.refs.dependants(t.name, mine) : new Map<string, Set<string> | null>();
  for (const [name, xs] of [[t.name, ids] as const, ...deps].filter(([, xs]) => xs!.size)) {
    await checkRows(check, name, xs!);
  }
}

async function checkRows(check: Check, name: string, uids: Set<string>) {
  const { ctx, w } = check;
  const u = tableOf(w, name);
  const { document } = compile(w, name, u);
  const rows = (await ctx.store.byUid([...uids])).filter((r) => r.tbl === u.uid);
  const now = await computed(ctx, name, u, rows);
  for (const [i, r] of rows.entries()) {
    if (same([now[i].data, now[i].note ?? null], [r.data, r.note ?? null])) {
      continue;
    }
    if (check.moved.has(r.uid)) {
      await nameDiffering(check, document, name, r);
    } else {
      check.add.push({ table: name, id: r.id });
    }
  }
}

// A moved row names the rows it reads that differ between the sides; a mismatch with nothing to name, the row itself.
async function nameDiffering(check: Check, document: RowDocument, name: string, r: Found) {
  const here = (await evaluated(check.ctx, check.w, document, [r])).cache;
  const there = (await evaluated(check.other, check.w, document, [r])).cache;
  const rows = differing(here, there);
  for (const v of rows) {
    check.add.push({ table: check.names.get(v.tbl)!, id: v.id });
  }
  if (!rows.length) {
    check.add.push({ table: name, id: r.id });
  }
}

function refuseUnselected(add: Select[]) {
  const named = [...new Map(add.map((x) => [JSON.stringify(x), x])).values()];
  if (named.length) {
    throw new EngineError(
      'incomplete_selection',
      `select also (formulas): ${named.map((a) => `${a.table}/${a.id}`).join(', ')}`,
      named.slice(0, FIRST_N),
    );
  }
}
