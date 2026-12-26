// Partial commit and partial revert of a selection: tables, rows, object fields of a row.
// Commit: the revision gets the next free number R between Head and the Draft number D (`seq` steps
// by STEP, so every Draft has room below it). Selected versions move from D to R; a selected field gets
// a new version at R (the Head row with that field from the Draft), and the Draft keeps its full row at
// D. The rest of the Draft is not touched (`ended`: the seal job after the commit). Revert: the selected versions leave D (a field gets its Head value back). Writes cost
// by the selection; reading the Draft's change list costs by the Draft size; never by table size.
// The base refuses what it knows (new table, migration, field of a new/removed/renamed row, path into
// an array); plugins check the result through `checkPartial`, a commit also through `beforeCommit`.
// A merged row goes through plugins `prepare` (e.g. computed fields follow the merged inputs) and must be valid
// (e.g. a union discriminator taken alone is not). Refusal: incomplete_selection.
import pg from 'pg';
import type { Sql } from 'sql-template-tag';
import { EngineError, type Path, type Select } from '../../foundation/types/types.ts';
import { catalog, type Schemas } from '../../data/tables/catalog.ts';
import { refsIn } from '../../foundation/schema-model/definitions.ts';
import { get, graft, pathChecked, uniq } from '../../foundation/kit/data.ts';
import type { CtxOf, Moved, Plugin } from '../../runtime/plugin-host/plugin.ts';
import type { Edges } from '../../data/refs/edges.ts';
import type { WritePath } from '../../data/rows/write.ts';
import { dropMigration, insertRev, lockBranch, moveHead } from '../../versioning/branches/index.ts';
import { CATALOG, hasChanges, rowsAt, taken, uidsById } from '../../versioning/versions/index.ts';
import { nextRev, publish, unmerge, unpublish, writtenAt } from './store/partial.ts';
import type { Point, Put } from '../../foundation/db/index.ts';
import { noted } from '../../versioning/calls/index.ts';

type Change = { uid: string; tbl: string; id: string | null; was?: string | null }; // was = id at Head
// A resolved selection: table uid, row uid (absent = the whole table), field path.
export type Item = { t: string; u?: string; path?: Path };

// The one selection resolver (partial, change sets, merge): names and ids -> items, other properties kept. `table`: a
// table uid by name; `row`: a row uid of table t by id. Not found: refused (`strict`) or left out.
export const items = <S extends Select>(
  select: S[],
  table: (name: string) => string | undefined,
  row: (t: string, id: string) => string | undefined,
  strict = true,
) =>
  select.flatMap(({ table: name, id, path, ...rest }) => {
    if (path !== undefined) pathChecked(path);
    const t = table(name);
    const u = t && id !== undefined ? row(t, id) : undefined;
    const gone = !t || (id !== undefined && !u);
    if (gone && strict)
      throw new EngineError('not_found', t ? `no Draft change: ${name}/${id}` : `no such table: ${name}`);
    return gone
      ? []
      : [{ ...rest, t, ...(u ? { u } : {}), ...(path?.length ? { path } : {}) } as Item & Omit<S, keyof Select>];
  });

const tablesAt = async (q: pg.PoolClient, p: Point) => new Map((await catalog(q, p)).content.map((r) => [r.uid, r.id]));

// The parts a partial commit or revert uses; `afterCommit`: what a commit's statement also queues.
type Uses = {
  plugins: Plugin[];
  hooks: Plugin[];
  schemas: Schemas;
  edges: Edges;
  path: WritePath;
  ctxOf: CtxOf;
  afterCommit: (branch: number) => Sql;
};

// `branch`: the id of a branch the caller has locked (lockDraft).
export async function partial(
  engine: Uses,
  c: pg.PoolClient,
  branch: number,
  select: Select[] | Item[],
  commit: boolean,
  message?: string,
) {
  const {
    rows: [b],
  } = await lockBranch(c, branch);
  const draft: Point = { branch: b.id, rev: b.draft };
  const head: Point = { branch: b.id, rev: b.head };
  const all: Change[] = await writtenAt(c, draft);
  const withWas = async (xs: Change[]) => {
    const prev = await rowsAt(
      c,
      head,
      xs.map((x) => x.uid),
    );
    for (const x of xs) x.was = prev.get(x.uid)?.id ?? null;
    return prev;
  };
  await withWas(all.filter((x) => x.tbl === CATALOG));
  const [atHead, atDraft] = [await tablesAt(c, head), await tablesAt(c, draft)];
  const names = new Map([...atHead, ...atDraft]);
  // a name as the Draft holds it, else as the Head held it (a table renamed or deleted in the Draft)
  const holders = (at: Map<string, string>) => new Map([...at].map(([uid, name]) => [name, uid]));
  const byName = new Map([...holders(atHead), ...holders(atDraft)]);
  const rowSel = (select as Select[]).filter((s) => s.id !== undefined && byName.has(s.table));
  // Head rows with a selected id (a Draft rename or removal is matched by it)
  const headUid = await uidsById(
    c,
    head,
    rowSel.map((s) => byName.get(s.table)!),
    rowSel.map((s) => s.id!),
  );
  const resolvedAlready = select.length > 0 && 't' in select[0];
  const chosenItems = resolvedAlready
    ? (select as Item[])
    : items(
        select as Select[],
        (n) => byName.get(n),
        (t, id) =>
          (all.find((x) => x.tbl === t && x.id === id) ?? all.find((x) => x.uid === headUid.get(`${t}/${id}`)))?.uid,
      );

  // The selection as whole versions, fields per row, whole tables.
  const whole = new Set<string>();
  const paths = new Map<string, Path[]>();
  const tables = new Set<string>();
  // A table goes where the selection lands under its name there; the table holding that name there goes along (whole),
  // and so on: a name is never held twice.
  const [leaving, landing] = commit ? [atDraft, holders(atHead)] : [atHead, holders(atDraft)];
  const holderOfItsName = (t: string) => landing.get(leaving.get(t) ?? '');
  const takeTable = (t: string) => {
    for (let x: string | undefined = t; x !== undefined && !tables.has(x); x = holderOfItsName(x)) tables.add(x);
  };
  const wholeRows = new Set<string>();
  for (const { t, u, path } of chosenItems) {
    if (!u) takeTable(t);
    else if (path) paths.set(u, [...(paths.get(u) ?? []), path]);
    else wholeRows.add(u);
  }
  // A commit: a row likewise takes along the Head row holding its Draft id, and so on (a revert refuses below).
  const rowsAlong: Select[] = [];
  for (let next = [...wholeRows]; commit && next.length;) {
    const arriving = all.filter((x) => next.includes(x.uid) && x.id !== null);
    const holder = await uidsById(
      c,
      head,
      arriving.map((x) => x.tbl),
      arriving.map((x) => x.id!),
    );
    const heldByAnother = arriving.filter((x) => !wholeRows.has(holder.get(`${x.tbl}/${x.id}`) ?? x.uid));
    rowsAlong.push(...heldByAnother.map((x) => ({ table: names.get(x.tbl)!, id: x.id! })));
    next = heldByAnother.map((x) => holder.get(`${x.tbl}/${x.id}`)!);
    next.forEach((u) => wholeRows.add(u));
  }
  const picked = new Set(chosenItems.map((i) => i.u ?? i.t));
  const along = [...[...tables].filter((t) => !picked.has(t)).map((t) => ({ table: names.get(t)! })), ...rowsAlong];
  // a row without a path, or a table: its catalog row and all its rows
  const selectedWhole = (x: Change) => wholeRows.has(x.uid) || tables.has(x.uid) || tables.has(x.tbl);
  for (const x of all) if (selectedWhole(x)) whole.add(x.uid);
  for (const u of whole) paths.delete(u);
  const chosen = all.filter((x) => whole.has(x.uid) || paths.has(x.uid));
  const fielded = chosen.filter((x) => paths.has(x.uid));
  const prev = await withWas(chosen.filter((x) => x.tbl !== CATALOG));
  const ids = (xs: Change[]) => xs.map((x) => x.uid);
  const now = await rowsAt(c, draft, ids(chosen.filter((x) => x.tbl !== CATALOG)));

  // What the base knows a selection needs.
  const missing: Select[] = [];
  const isNew = new Set(all.filter((x) => x.tbl === CATALOG && x.was === null).map((x) => x.uid));
  const inNewTableLeftOut = (x: Change) => isNew.has(x.tbl) && !tables.has(x.tbl);
  if (commit) for (const x of chosen.filter(inNewTableLeftOut)) missing.push({ table: names.get(x.tbl)! });
  const migrated: string[] = b.migrated ? b.migrated_tables : [];
  const inMigration = chosen.some((x) => migrated.includes(x.tbl) || migrated.includes(x.uid));
  if (inMigration) for (const t of migrated) if (!tables.has(t)) missing.push({ table: names.get(t)! });
  const drafted = await engine.schemas.tables(c, draft);
  const nodesOf = new Map(drafted.map((t) => [t.uid, t.nodes]));
  for (const x of fielded) {
    const table = names.get(x.tbl)!;
    if (x.id !== x.was) missing.push({ table, id: (x.id ?? x.was)! });
    const arrayAt = (path: Path) =>
      Array.isArray(get(now.get(x.uid)?.data, path)) || Array.isArray(get(prev.get(x.uid)?.data, path));
    for (const p of paths.get(x.uid)!) {
      const pair = engine.edges.pairOf(nodesOf.get(x.tbl) ?? [], p); // a pair {table, row} is one unit: select it whole
      if (pair && pair.length < p.length) missing.push({ table, id: x.id!, path: p.slice(0, pair.length) });
      for (let i = 1; i < p.length; i++)
        if (arrayAt(p.slice(0, i))) missing.push({ table, id: x.id!, path: p.slice(0, i) });
    }
  }
  if (missing.length)
    throw new EngineError(
      'incomplete_selection',
      `select also: ${uniq(missing)
        .map((m) => JSON.stringify(m))
        .join(', ')}`,
      uniq(missing),
    );

  const merge = async (x: Change, to: typeof prev, from: typeof prev) => {
    // plugins `prepare` the merged row, then it must be valid
    const table = names.get(x.tbl)!;
    const t = drafted.find((d) => d.uid === x.tbl)!;
    const { e, valid } = await engine.path.prepareRows(
      engine.ctxOf(c, draft),
      t,
      table,
      [
        {
          id: x.id!,
          uid: x.uid,
          data: paths.get(x.uid)!.reduce((d, p) => graft(d, from.get(x.uid)!.data, p), to.get(x.uid)!.data),
        },
      ],
      { bad: [] },
    );
    if (!valid.length)
      throw new EngineError(
        'incomplete_selection',
        `select also: the whole row ${table}/${x.id} (its fields alone make it invalid)`,
        [{ table, id: x.id! }],
      );
    return { data: JSON.stringify(e.rows[0].data), note: JSON.stringify((e.rows[0] as Put).note ?? null) }; // stored together
  };
  await unmerge(c, b.id);
  let result = draft;
  const part = () => ({ rows: chosen.length - fielded.length, fields: fielded.length }); // whole versions, rows built from fields
  if (commit) {
    // The next free number in D's own block (a full revert leaves D - 1: still that block); the selected versions move
    // there, the fields get a merged version.
    const r = await nextRev(c, b.id);
    const fields = [];
    for (const x of fielded) fields.push({ tbl: x.tbl, uid: x.uid, id: x.id!, ...(await merge(x, prev, now)) });
    await publish(c, draft, r, ids(chosen.filter((x) => whole.has(x.uid))), fields);
    await insertRev(c, { branch: b.id, rev: r }, engine.afterCommit(b.id), message); // its seal and a policy's run queued
    noted('commit', () => ({ branch: b.id, rev: r, parent: b.head, partial: part() }));
    await moveHead(c, b.id, r, inMigration);
    result = { branch: b.id, rev: r };
    const changed = await hasChanges(c, head, result);
    if (!changed) throw new EngineError('no_changes', 'the selection equals Head'); // e.g. rows edited back
  } else {
    // Selected versions leave D.
    const fields = [];
    for (const x of fielded) fields.push({ uid: x.uid, ...(await merge(x, now, prev)) });
    await unpublish(c, draft, ids(chosen.filter((x) => whole.has(x.uid))), fields);
    noted('revert', () => ({ branch: b.id, draft: b.draft, partial: part() }));
    if (inMigration) await dropMigration(c, b.id);
  }

  // An id is never held twice where the change lands: the row holding it there is to select too.
  const twice = await taken(c, result, ids(chosen.filter((x) => x.tbl !== CATALOG)));
  if (twice.length)
    throw new EngineError(
      'incomplete_selection',
      `select also: the other row holding ${twice.map((x) => x.id).join(', ')}`,
      twice.map((x) => ({ table: names.get(x.tbl)!, id: x.id })),
    );
  // Every table and definition resolves where the change lands (the new Head; the Draft after a revert).
  const cat = (await catalog(c, result)).content;
  const gone = uniq(
    cat
      .flatMap((r) => refsIn(r.data.schema))
      .filter((x) => !cat.some((r) => r.id === x) && !(x in engine.schemas.kinds))
      .map((table) => ({ table })),
  );
  if (gone.length)
    throw new EngineError(
      'incomplete_selection',
      `select also: ${gone.map((m) => m.table).join(', ')} (used where the selection lands)`,
      gone,
    );
  // Plugins check the new state against the changes it got (a revert reverses each change).
  const after = await tablesAt(c, result);
  const moved: Moved[] = chosen.map((x) => ({
    table: after.get(x.tbl) ?? names.get(x.tbl) ?? '',
    tbl: x.tbl,
    uid: x.uid,
    id: commit ? x.id : x.was!,
    was: commit ? x.was! : x.id,
    data: [prev.get(x.uid)?.data ?? null, now.get(x.uid)?.data ?? null],
  }));
  for (const p of engine.hooks)
    await p.checkPartial?.(engine.ctxOf(c, result), moved, engine.ctxOf(c, commit ? draft : head));
  if (commit) for (const p of engine.plugins) await p.beforeCommit?.(engine.ctxOf(c, result));
  return along; // what the selection took along
}
