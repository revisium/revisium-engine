import type { Select } from '../../../foundation/types/index.ts';
import type { Ctx, Table } from '../../../runtime/plugin-host/index.ts';
import { CATALOG } from '../../../versioning/versions/index.ts';
import { TABLES } from '../addresses.ts';
import type { Target } from '../edges.ts';
import { namedRefusal } from '../refusals.ts';

// Stored targets that are no live row of their table at the point: a uid gone, or of another table.
export async function absentTargets(ctx: Ctx, groups: Target[]) {
  const missing: Select[] = [];
  const tables = groups.some((g) => g.ids.length) ? await ctx.tables() : [];
  for (const g of groups.filter((x) => x.ids.length)) {
    const t = targetTable(tables, g);
    const allowed = t && (!g.to || g.to.includes(t.name));
    const ids = allowed ? await ctx.store.absent(t.uid, g.ids) : g.ids;
    missing.push(...ids.map((id) => ({ table: t?.name ?? g.table, id })));
  }

  return missing;
}

// A target removed meanwhile is named by its last id.
export async function refuseDanglingTargets(ctx: Ctx, groups: Target[]) {
  const gone = await absentTargets(ctx, groups);
  if (!gone.length) {
    return;
  }
  const last = new Map((await ctx.store.lastNames(gone.map((m) => m.id!))).map((n) => [n.uid, n.id]));
  throw namedRefusal(
    'dangling_ref',
    'links to missing rows',
    gone.map((m) => ({ ...m, id: last.get(m.id!) ?? m.id })),
  );
}

function targetTable(tables: Table[], g: Target) {
  if (g.table === TABLES) {
    return { name: TABLES, uid: CATALOG };
  }

  return tables.find((x) => x.name === g.table || x.uid === g.table);
}
