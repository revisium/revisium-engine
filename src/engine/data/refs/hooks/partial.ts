import type { Select } from '../../../foundation/types/types.ts';
import { FIRST_N } from '../../../foundation/kit/data.ts';
import type { Ctx, Moved, Table } from '../../../runtime/plugin-host/index.ts';
import { CATALOG } from '../../../versioning/versions/index.ts';
import { TABLES, fieldsOf } from '../addresses.ts';
import type { Edge, Edges } from '../edges.ts';
import { namedRefusal } from '../refusals.ts';
import { absentTargets } from './targets.ts';
import type { Stored } from './types.ts';

// `rows`: the stored rows that moved, by table uid (read once, for both checks of moved rows).
type Landing = { edges: Edges; ctx: Ctx; moved: Moved[]; tables: Table[]; rows: Map<string, Stored[]> };

// `other`: the Draft after a partial commit, the Head after a revert.
export async function checkPartial(edges: Edges, ctx: Ctx, moved: Moved[], other: Ctx) {
  const tables = await ctx.tables();
  const landing = { edges, ctx, moved, tables, rows: await movedRows(ctx, moved, tables) };
  const add: Select[] = [
    ...(await targetsGone(landing, other)),
    ...(await referrersOfRemoved(landing)),
    ...(await fieldAddressesGone(landing)),
    ...(await referrersOfRenamed(landing)),
    ...missingTargetTables(landing),
  ];
  if (add.length) {
    throw namedRefusal('incomplete_selection', 'select also', add);
  }
}

async function movedRows(ctx: Ctx, moved: Moved[], tables: Table[]) {
  const rows = new Map<string, Stored[]>();
  for (const t of tables) {
    const uids = moved.filter((m) => m.tbl === t.uid && m.id !== null).map((m) => m.uid);
    rows.set(t.uid, uids.length ? await ctx.store.byUid(uids) : []);
  }

  return rows;
}

// A target that moved out is named by its referrers (referrersOfRemoved); the others by their name in `other`.
async function targetsGone(landing: Landing, other: Ctx) {
  const add: Select[] = [];
  for (const t of landing.tables) {
    const rows = landing.rows.get(t.uid)!;
    const absent = rows.length ? await absentTargets(landing.ctx, landing.edges.targets(t.nodes, rows)) : [];
    const gone = absent.filter((g) => !landing.moved.some((m) => m.uid === g.id));
    const names = new Map((await other.store.names(gone.map((g) => g.id!))).map((n) => [n.uid, n.id]));
    add.push(...gone.map((g) => ({ table: g.table, id: names.get(g.id!) ?? g.id })));
  }

  return add;
}

async function referrersOfRemoved(landing: Landing) {
  const add: Select[] = [];
  for (const m of landing.moved.filter((x) => x.id === null)) {
    const into = await landing.edges.into(landing.ctx, m.tbl === CATALOG ? TABLES : m.table);
    const by = await landing.ctx.store.referrers(into, m.uid, undefined, FIRST_N);
    add.push(...by.map((b) => ({ table: b.table, id: b.id })));
  }

  return add;
}

// A field address no table has at the point, held by a moved row (select its table too) or by a row of a moved table
// (select the row).
async function fieldAddressesGone(landing: Landing) {
  const add: Select[] = [];
  const live = new Set((await fieldsOf(landing.ctx, landing.tables)).map((f) => f.addr));
  const cats = landing.moved.filter((m) => m.tbl === CATALOG).map((m) => m.uid);
  for (const t of landing.tables) {
    const fieldReferences = landing.edges.edgesOf(t.nodes).filter((x) => x.of);
    if (!fieldReferences.length) {
      continue;
    }
    for (const f of fieldReferences) {
      const rows = [...landing.rows.get(t.uid)!, ...(await landing.ctx.store.byValue(t.uid, [f.of!], cats))];
      for (const r of rows) {
        const gap = gapOf(landing, t, f, r);
        landing.edges.each(t.nodes, r.data, (v, e) => {
          if (e === f && !live.has(v)) {
            add.push(gap);
          }
        });
      }
    }
  }

  return add;
}

function gapOf(landing: Landing, t: Table, f: Edge, r: Stored): Select {
  if (landing.moved.some((m) => m.uid === r.uid)) {
    return { table: landing.tables.find((x) => x.uid === r.data[f.of!])?.name ?? r.data[f.of!] };
  }

  return { table: t.name, id: r.id };
}

async function referrersOfRenamed(landing: Landing) {
  const add: Select[] = [];
  const renamedTable = (m: Moved) => m.tbl === CATALOG && m.was !== null && m.was !== m.id;
  for (const m of landing.moved.filter(renamedTable)) {
    const by = new Set((await landing.edges.into(landing.ctx, m.was!)).map((f) => f.table));
    add.push(...[...by].map((table) => ({ table })));
  }

  return add;
}

// A table or field reference's target (`#tables`, `#fields`) is the catalog: always there.
function missingTargetTables(landing: Landing) {
  const add: Select[] = [];
  const targetMissing = (f: Edge) => !f.target.startsWith('#') && !landing.tables.some((x) => x.name === f.target);
  for (const t of landing.tables.filter((x) => landing.moved.some((m) => m.uid === x.uid))) {
    for (const f of landing.edges.edgesOf(t.nodes).filter(targetMissing)) {
      add.push({ table: f.target });
    }
  }

  return add;
}
