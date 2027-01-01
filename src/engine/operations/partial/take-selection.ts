import type { Path, Select } from '../../foundation/types/index.ts';
import { CATALOG, rowsAt, uidsById } from '../../versioning/versions/index.ts';
import { holders, uidsOf, withHeadIds, type Change, type Rows, type Run } from './request.ts';
import { items, type Item } from './selection.ts';

type Sets = { whole: Set<string>; paths: Map<string, Path[]>; tables: Set<string>; along: Select[] };

// What a selection takes: whole versions, fields per row, whole tables, what it took along to stand, and those versions
// as Head and the Draft hold them.
export type Taken = Sets & { chosen: Change[]; fielded: Change[]; prev: Rows; now: Rows; inMigration: boolean };

export async function takeSelection(run: Run, select: Select[] | Item[]): Promise<Taken> {
  const chosen = await chosenItems(run, select);
  const tables = tablesTaken(run, chosen);
  const { wholeRows, paths } = rowsTaken(chosen);
  const rowsAlong = run.commit ? await rowsTakenAlong(run, wholeRows) : [];
  const along = [...tablesAlong(run, chosen, tables), ...rowsAlong];
  const whole = new Set(uidsOf(run.all.filter((x) => wholeRows.has(x.uid) || tables.has(x.uid) || tables.has(x.tbl))));
  for (const u of whole) {
    paths.delete(u);
  }

  return withVersions(run, { whole, paths, tables, along });
}

async function withVersions(run: Run, sets: Sets): Promise<Taken> {
  const chosen = run.all.filter((x) => sets.whole.has(x.uid) || sets.paths.has(x.uid));
  const rows = chosen.filter((x) => x.tbl !== CATALOG);
  const prev = await withHeadIds(run.c, run.head, rows);
  const now = await rowsAt(run.c, run.draft, uidsOf(rows));
  const fielded = chosen.filter((x) => sets.paths.has(x.uid));
  const inMigration = chosen.some((x) => run.migrated.includes(x.tbl) || run.migrated.includes(x.uid));
  return { ...sets, chosen, fielded, prev, now, inMigration };
}

// A row by its Draft id, else by the id its Head row held (a Draft rename or removal).
async function chosenItems(run: Run, select: Select[] | Item[]): Promise<Item[]> {
  if (select.length > 0 && 't' in select[0]) {
    return select as Item[];
  }

  const sel = select as Select[];
  const rowSel = sel.filter((s) => s.id !== undefined && run.byName.has(s.table));
  const headUid = await uidsById(
    run.c,
    run.head,
    rowSel.map((s) => run.byName.get(s.table)!),
    rowSel.map((s) => s.id!),
  );
  const changeOf = (t: string, id: string) =>
    run.all.find((x) => x.tbl === t && x.id === id) ?? run.all.find((x) => x.uid === headUid.get(`${t}/${id}`));
  return items(sel, { table: (n) => run.byName.get(n), row: (t, id) => changeOf(t, id)?.uid });
}

// A table goes where the selection lands under its name there; the table holding that name there goes along, whole, and
// so on: a name is never held twice.
function tablesTaken(run: Run, chosen: Item[]): Set<string> {
  const [leaving, landing] = run.commit ? [run.atDraft, holders(run.atHead)] : [run.atHead, holders(run.atDraft)];
  const holderOfItsName = (t: string) => landing.get(leaving.get(t) ?? '');
  const tables = new Set<string>();
  for (const { t } of chosen.filter((i) => !i.u)) {
    for (let x: string | undefined = t; x !== undefined && !tables.has(x); x = holderOfItsName(x)) {
      tables.add(x);
    }
  }

  return tables;
}

function rowsTaken(chosen: Item[]) {
  const wholeRows = new Set<string>();
  const paths = new Map<string, Path[]>();
  for (const { u, path } of chosen) {
    if (u && path) {
      paths.set(u, [...(paths.get(u) ?? []), path]);
    } else if (u) {
      wholeRows.add(u);
    }
  }

  return { wholeRows, paths };
}

// A commit: a row takes along the Head row holding its Draft id, and so on (a revert refuses instead: landing-checks.ts).
async function rowsTakenAlong(run: Run, wholeRows: Set<string>): Promise<Select[]> {
  const along: Select[] = [];
  for (let next = [...wholeRows]; next.length;) {
    const arriving = run.all.filter((x) => next.includes(x.uid) && x.id !== null);
    const holder = await uidsById(
      run.c,
      run.head,
      arriving.map((x) => x.tbl),
      arriving.map((x) => x.id!),
    );
    const holderOf = (x: Change) => holder.get(`${x.tbl}/${x.id}`);
    const heldByAnother = arriving.filter((x) => !wholeRows.has(holderOf(x) ?? x.uid));
    along.push(...heldByAnother.map((x) => ({ table: run.names.get(x.tbl)!, id: x.id! })));
    next = heldByAnother.map((x) => holderOf(x)!);
    next.forEach((u) => wholeRows.add(u));
  }

  return along;
}

function tablesAlong(run: Run, chosen: Item[], tables: Set<string>): Select[] {
  const picked = new Set(chosen.map((i) => i.u ?? i.t));
  return [...tables].filter((t) => !picked.has(t)).map((t) => ({ table: run.names.get(t)! }));
}
