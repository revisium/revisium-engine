// Merge and cherry-pick: what the Draft of a branch must become to take the changes of `from`
// since the newest revision both see. 3-way by row identity (uid): a row only one side changed takes that
// side; a row both changed merges object fields (an array or a union value is one unit), the same field changed both ways
// is a conflict, as are remove vs change and two different renames. Tables and definitions are catalog
// rows and merge the same way, their schema as one unit. `select` (as for a partial commit) limits the
// changes taken; `resolve` decides conflicts per table, row or field. Cost: the changes since the base.
// A table whose schema the merge takes from the source replays the source's steps (its migration log) on the target's
// rows when the target's log is a prefix of the source's; else (the logs diverged) the target's rows are only validated.
// The executor writes them as ordinary Draft writes with every hook. Change sets are not merged.
import { isDeepStrictEqual as same } from 'node:util';
import type pg from 'pg';
import {
  EngineError,
  type At,
  type LogEntry,
  type LogOp,
  type MergeOptions,
  type Op,
  type Operation,
  type Path,
  type Select,
} from '../../foundation/types/types.ts';
import { BUILTIN, catalog, kindOf, writeCatalog, type Schemas } from '../../data/tables/catalog.ts';
import { changeSets } from '../partial/changesets.ts';
import { items, type Item } from '../partial/partial.ts';
import { graft, map, plain, underPattern } from '../../foundation/kit/data.ts';
import { placed, refPaths, version } from '../../foundation/schema-model/definitions.ts';
import { ID, expanded, fields, type Refs } from '../../foundation/schema-model/tree.ts';
import { admitted, type InDraft } from '../../runtime/draft-guard/guards.ts';
import { claimMigration } from '../migrations/job.ts';
import { replay } from '../migrations/store/transform.ts';
import { castFailed } from '../../runtime/generations/generation.ts';
import { baseRev, mergedPoints, recordMerged } from './store/history.ts';
import { setMigratedTables } from '../../versioning/branches/store/branches.ts';
import type { Event, Plugin } from '../../runtime/plugin-host/plugin.ts';
import type { Edges } from '../../data/refs/edges.ts';
import type { WritePath } from '../../data/rows/write.ts';
import { noted, pending } from '../../versioning/calls/store/requests.ts';
import {
  CATALOG,
  changedRows,
  moveRow,
  rowsAt,
  sourcePoint,
  taken,
  uidsById,
} from '../../versioning/versions/store/versions.ts';
import type { Point, Q, Scope, Stored } from '../../foundation/db/store.ts';

type V = { id: string; data: any } | null;
type Changed = Awaited<ReturnType<typeof changedRows>>[number];
export type Write = { tbl: string; uid: string; table: string; ours: V; to: V }; // table: its name

const row = (id: string | null | undefined, data: any): V => (id ? { id, data } : null);
const ROW_OPS = ['add', 'remove', 'move', 'cast', 'encode', 'decode'];

// The steps of log `b` after log `a` when `a` is a prefix of `b` (by position and step id); null: the logs diverged.
export const after = (a: LogEntry[] = [], b: LogEntry[] = []) =>
  a.every((e, i) => b[i]?.g === e.g) ? b.slice(a.length) : null;
export const ops = (l: LogEntry[] | null | undefined) => (l ?? []).flatMap((e) => e.ops);

// A field merged and compared as one value: a union value, or a pair {table, row}.
export const unitIn = (edges: Edges, ns: Parameters<Edges['pairOf']>[0]) => (path: Path) =>
  ns.some((n) => n.schema.oneOf && n.path && n.path.length === path.length && underPattern(path, n.path)) ||
  edges.pairOf(ns, path)?.length === path.length;

// The writes that bring `theirs` into the Draft `ours`, and `mine`: the rows the target changed since the base;
// unresolved conflicts refuse (merge_conflict).
// `derived(tbl, source)`: field paths plugins compute in the target's schema or the source's (left out of every view: never
// a conflict, recomputed on write); `unit(tbl, path)`: a field merged as one value (a union); `kept(tbl, m)`: the target's
// schema holds the node of marker `m` with the keyword value its frozen use stands for; `refsOf`: the definitions of a catalog (features/schema/catalog.ts).
async function plan(
  q: Q,
  ours: Point,
  theirs: Point,
  opts: MergeOptions,
  derived: (tbl: string, source: boolean) => Path[],
  unit: (tbl: string, path: Path) => boolean,
  kept: (tbl: string, m: LogOp) => boolean,
  refsFrom: (cat: Stored[]) => Refs,
): Promise<{ writes: Write[]; mine: Changed[] }> {
  const b0 = await baseRev(q, ours, theirs);
  const byName = new Map<string, string>(); // name → uid and uid → name
  const names = new Map<string, string>(); // uid → name
  const cats = [
    (await catalog(q, b0, true)).content,
    (await catalog(q, theirs, true)).content,
    (await catalog(q, ours, true)).content,
  ];
  for (const t of cats.flat()) byName.set(t.id, t.uid).set(t.uid, t.id);
  for (const t of cats.flat()) names.set(t.uid, t.id);
  const odd = cats[2].filter(
    (r) =>
      r.id.startsWith(BUILTIN) && version(r.data.schema) !== version(cats[1].find((x) => x.id === r.id)?.data.schema),
  );
  if (odd.length)
    throw new EngineError(
      'upgrade_required',
      `built-in versions differ: ${odd.map((r) => r.id).join(', ')}; upgrade the older side first`,
      odd.map((r) => ({ table: r.id })),
    );
  const changes = await changedRows(q, b0, theirs);
  const now = await rowsAt(
    q,
    ours,
    changes.map((c) => c.uid),
  );
  const resolved = <S extends Select>(sel: S[]) =>
    items(
      sel,
      (n) => byName.get(n),
      (t, id) => changes.find((c) => c.tbl === t && [c.from_id, c.to_id, now.get(c.uid)?.id].includes(id))?.uid,
      false,
    );
  const [select, resolve] = [opts.select && resolved(opts.select), resolved(opts.resolve ?? [])];
  const differs = (c: Changed) => !same(row(now.get(c.uid)?.id, now.get(c.uid)?.data), row(c.from_id, c.from_data)); // the target changed it since the base
  const hist = await history(
    q,
    ours,
    theirs,
    changes.filter(differs).map((c) => c.uid),
  );
  const conflicts: Select[] = [];
  const writes: Write[] = [];
  const failed: Select[] = [];
  const lost: Select[] = [];
  const mine = await changedRows(q, b0, ours);
  const skipped: [string, LogEntry[] | null][] = [];
  // Steps per table whose catalog row is at the source's state: after the target's log (o) and the base's (b).
  const steps = new Map<string, { o: LogEntry[] | null; b: LogEntry[] | null }>();
  const replayed = new Map<string, any>();
  // Each view without derived values (every occurrence, also inside array items): the write recomputes them.
  const views = (tbl: string, source: boolean) => {
    const dv = tbl === CATALOG ? [] : derived(tbl, source);
    const drop = (k: Path) => (h: any) =>
      plain(h) ? Object.fromEntries(Object.entries(h).filter(([x]) => x !== k.at(-1))) : h;
    return (v: V): V => v && { id: v.id, data: dv.reduce((d, k) => map(d, k.slice(0, -1), drop(k)), v.data) };
  };
  const stored = (c: Changed) => views(c.tbl, false)(row(now.get(c.uid)?.id, now.get(c.uid)?.data));
  // A row the target already took from the source (an earlier merge, as recorded) has that version as its base.
  const took = (c: Changed) =>
    hist
      .get(c.uid)
      ?.map(views(c.tbl, false))
      .some((h) => same(h, stored(c)));
  const one = (c: Changed) => {
    const cat = c.tbl === CATALOG;
    const key = cat ? c.uid : c.tbl;
    const table = names.get(key)!;
    const view = views(c.tbl, steps.has(c.tbl));
    const ourStored = stored(c);
    const again = (k: string, v: V) => v && (replayed.has(c.uid + k) ? { id: v.id, data: replayed.get(c.uid + k) } : v);
    const o = view(again('o', row(now.get(c.uid)?.id, now.get(c.uid)?.data)));
    const b = took(c) ? o : view(again('b', row(c.from_id, c.from_data)));
    let t = view(row(c.to_id, c.to_data));
    const on = (i: Item) => i.t === key && (i.u === undefined || i.u === c.uid);
    const picked = select?.filter(on);
    const notSelected = picked !== undefined && picked.length === 0;
    if (notSelected) {
      if (cat) skipped.push([table, after(now.get(c.uid)?.data.log, c.to_data?.log)]);
      return;
    }
    if (picked?.every((s) => s.path))
      t = b && { id: b.id, data: picked.reduce((d, s) => graft(d, t?.data, s.path!), b.data) };
    const decide = (path: string[] = []) => {
      const r = resolve.find((x) => on(x) && (x.path ?? []).every((k, i) => path[i] === k));
      if (!r) conflicts.push({ table, ...(cat ? {} : { id: (o ?? t ?? b)!.id }), ...(path.length ? { path } : {}) });
      return r?.take === 'theirs';
    };
    // Per field: unchanged on one side takes the other; objects merge by key; else a conflict, decided by `resolve`.
    const field = (base: any, our: any, their: any, path: string[]): any => {
      if (same(our, their) || same(their, base)) return our;
      if (same(our, base)) return their;
      const byKey = !cat && [base, our, their].every(plain) && !unit(c.tbl, path);
      if (byKey)
        return Object.fromEntries(
          [...new Set([...Object.keys(our), ...Object.keys(their)])]
            .map((k) => [k, field(base[k], our[k], their[k], [...path, k])])
            .filter(([, v]) => v !== undefined),
        );
      return decide(path) ? their : our;
    };
    // The id by the same rule: a rename on one side wins; two different renames are a conflict.
    const mergedId = (base: string, our: string, their: string) => {
      if (our === their || their === base) return our;
      if (our === base) return their;
      return decide() ? their : our;
    };
    // A table the source removed where the target added or changed rows; a row both sides added with equal data.
    const dropsMine = cat && !t && mine.some((m) => m.tbl === c.uid && m.to_id);
    const twin = !cat && !b && !o && mine.find((m) => m.tbl === c.tbl && !m.from_id && m.to_id === t?.id);
    const equalAdd = twin && same(view(row(twin.to_id, twin.to_data)), t);
    if (equalAdd) return;
    let to: V;
    if (same(o, t) || same(t, b)) to = o;
    else if (same(o, b) && !dropsMine) to = t;
    else if (!o || !t || !b) to = decide() ? t : o;
    else to = { id: mergedId(b.id, o.id, t.id), data: field(b.data, o.data, t.data, []) };
    const tookTheirSchema = cat && ourStored && to && t && same(to.data, t.data);
    if (tookTheirSchema)
      steps.set(c.uid, { o: after(ourStored.data.log, t!.data.log), b: after(c.from_data?.log, t!.data.log) });
    // Written when it differs from the stored row, or when it was replayed (prepared again: formula values, notes).
    const unchanged = same(to, ourStored) && !(to && replayed.has(c.uid + 'o'));
    if (unchanged) return;
    writes.push({ tbl: c.tbl, uid: c.uid, table, ours: ourStored, to });
  };
  // The target's rows of a table through the steps after its log. A formula the steps froze cannot be reproduced on rows
  // the source never computed it for: refused, unless the target's schema holds it as frozen and no row op precedes.
  const onto = async (tbl: string, rows: string | string[]) => {
    if (!rows.length) return [];
    const l = ops(steps.get(tbl)!.o);
    const table = names.get(tbl)!;
    const unreproducible = (x: LogOp, i: number) =>
      x.op === 'derived' && !x.on && (l.slice(0, i).some((y) => ROW_OPS.includes(y.op)) || !kept(tbl, x));
    const m = l.find(unreproducible);
    if (m)
      throw new EngineError(
        'unsupported',
        `${table}.${m.path.join('.')} stops being computed in the merged steps; commit the target's rows under the source ` +
          `schema: merge before the field stops being a formula, or resolve the table by theirs`,
        [{ table, path: m.path }],
      );
    const out = await replay(q, ours, l, rows);
    for (const r of out) {
      replayed.set(r.k, r.data);
      if (r.bad) failed.push({ table, id: r.id! ?? now.get(r.k.slice(0, -1))!.id! });
      const refusedLoss = r.lost && !opts.allowLoss;
      if (refusedLoss) lost.push({ table, id: r.id! });
    }
    return out;
  };
  for (const c of changes) if (c.tbl === CATALOG) one(c);
  // Entries of one step travel together: a selection that splits a step names the rest.
  const gs = new Set([...steps.values()].flatMap((s) => (s.o ?? []).map((e) => e.g)));
  const split = skipped.filter(([, l]) => l?.some((e) => gs.has(e.g)));
  if (split.length)
    throw new EngineError(
      'incomplete_selection',
      `select also: ${split.map(([t]) => t).join(', ')} (the same schema step)`,
      split.map(([table]) => ({ table })),
    );
  // A definition's steps reach the target's own use sites that no table entry of the source covers (a table or a field the
  // target added): its ops placed there replay over every row of the table, and the entries are appended to its log.
  const defs = [...steps].filter(([d]) => kindOf(names.get(d)!) === 'def');
  const placedOn = new Set<string>();
  const refs = refsFrom(cats[2]);
  for (const t of cats[2].filter((r) => kindOf(r.id) === 'table')) {
    const log: LogEntry[] = writes.find((w) => w.uid === t.uid)?.to?.data.log ?? t.data.log ?? [];
    const at = (d: string) => refPaths(t.data.schema, refs, names.get(d)!);
    const add = defs.flatMap(([d, s]) =>
      (s.o ?? [])
        .filter((e) => at(d).length && !log.some((x) => x.g === e.g))
        .map((e) => ({ g: e.g, ops: at(d).flatMap((p) => e.ops.map((o) => placed(o as Op, p) as LogOp)) })),
    );
    if (!add.length) continue;
    if (steps.has(t.uid))
      throw new EngineError(
        'unsupported',
        `${t.id}: the source changed it and the target uses a changed definition at a place of its own`,
        [{ table: t.id }],
      );
    steps.set(t.uid, { o: add, b: null });
    placedOn.add(t.uid);
    writes.push({
      tbl: CATALOG,
      uid: t.uid,
      table: t.id,
      ours: row(t.id, t.data),
      to: row(t.id, { ...t.data, log: [...log, ...add] }),
    });
  }
  // Replayed: the target and base views of a row both sides changed; every other row the target added or changed since the base.
  const sourced = new Set(changes.map((c) => c.uid));
  for (const [tbl, s] of steps) {
    // the base views follow the source's steps also when the target holds them already
    const changedOnBoth = (c: Changed) =>
      c.tbl === tbl && differs(c) && now.get(c.uid)?.data && !took(c) && !placedOn.has(tbl);
    const both = changes.filter(changedOnBoth);
    const replayBase = both.length > 0 && s.b?.length;
    if (replayBase) {
      const bases = Object.fromEntries(both.filter((c) => c.from_id).map((c) => [c.uid + 'b', c.from_data]));
      for (const r of await replay(q, ours, ops(s.b!), bases)) replayed.set(r.k, r.data);
    }
    if (!s.o?.length) continue;
    const ownChange = (c: Changed) => c.tbl === tbl && c.to_id && !sourced.has(c.uid);
    const own = placedOn.has(tbl) ? tbl : mine.filter(ownChange).map((c) => c.uid);
    const out = await onto(tbl, typeof own === 'string' ? own : [...own, ...both.map((c) => c.uid)]);
    const bothUids = new Set(both.map((c) => c.uid)); // as stored: pending known
    for (const r of out)
      if (bothUids.has(r.k)) replayed.set(r.k + 'o', r.data);
      else writes.push({ tbl, uid: r.k, table: names.get(tbl)!, ours: row(r.id, null), to: row(r.id, r.data) });
  }
  if (failed.length) throw castFailed(failed);
  if (lost.length)
    throw new EngineError(
      'data_loss',
      `the merged steps erase values of rows edited in this Draft: ${lost.map((r) => r.id).join(', ')}; merge with { allowLoss: true } to accept`,
      lost,
    );
  for (const c of changes) if (c.tbl !== CATALOG) one(c);
  if (conflicts.length)
    throw new EngineError(
      'merge_conflict',
      `changed on both sides: ${conflicts.map((x) => JSON.stringify(x)).join(', ')}`,
      conflicts,
    );
  return { writes, mine };
}

// These rows as the source showed them at each point a merge into the target's lineage recorded and the source point
// sees: every such point is a kept revision, so a squash never changes the answer.
async function history(q: Q, ours: Point, theirs: Point, uids: string[]) {
  const out = new Map<string, V[]>();
  const points = await mergedPoints(q, ours, theirs);
  for (const p of points)
    for (const [uid, r] of await rowsAt(q, p, uids)) out.set(uid, [...(out.get(uid) ?? []), row(r.id, r.data)]);
  return out;
}

// The executor: the plan as ordinary Draft writes with every hook: catalog renames and puts (a changed schema of an
// existing table or definition = the Draft's one migration), then rows: renames, puts (prepare, validate),
// removals; tables removed last; then every `after`, against the merged state. It finishes in the call (no job); the
// index builds of the tables it changed are `pending`; `changes`: the rows and tables it wrote.
// Admitted under the target's lock (guard table); a source Draft is locked and admitted too, so the plan reads it as one state.
export async function merge(
  engine: { db: pg.Pool; plugins: Plugin[]; schemas: Schemas; edges: Edges; path: WritePath; inDraft: InDraft },
  s: Scope,
  branch: string,
  from: At,
  opts: MergeOptions,
): Promise<Operation<{ changes: number }>> {
  const fromDraft = 'at' in from && from.at === 'draft';
  return engine.inDraft(
    s,
    branch,
    'merge',
    async (ctx) => {
      if (fromDraft) await admitted(ctx.q, s, from.branch, 'merge', true);
      const theirs = await sourcePoint(ctx.q, s, from);
      const before = new Map((await ctx.tables()).map((t) => [t.uid, t.nodes]));
      const source = new Map((await engine.schemas.tables(ctx.q, theirs)).map((t) => [t.uid, t.nodes]));
      const computed = engine.plugins.filter((p) => p.derived).map((p) => p.keyword);
      const derived = (tbl: string, src: boolean) =>
        computed.flatMap((k) => fields((src ? source : before).get(tbl) ?? [], k).map((f) => f.keys));
      const frozen = (m: LogOp) => expanded((m as { was?: object }).was ?? {}, engine.schemas.kinds);
      const kept = (tbl: string, m: LogOp) =>
        !!before.get(tbl)?.some((n) => n.schema[ID] === m.id && computed.some((k) => same(n.schema[k], frozen(m)[k])));
      const unit = (tbl: string, path: Path) => unitIn(engine.edges, before.get(tbl) ?? [])(path);
      const { writes, mine: changed } = await plan(
        ctx.q,
        ctx.p,
        theirs,
        opts,
        derived,
        unit,
        kept,
        engine.schemas.refsOf,
      );
      // An id another row holds here (both sides created a row or table with one name, independently): a conflict, before any write.
      const puts = writes.filter((w) => w.to);
      const held = await uidsById(
        ctx.q,
        ctx.p,
        puts.map((w) => w.tbl),
        puts.map((w) => w.to!.id),
      );
      // held by another row that does not leave that id in this merge
      const heldByAnother = (w: Write) => {
        const holder = held.get(`${w.tbl}/${w.to!.id}`);
        return holder && holder !== w.uid && !writes.some((x) => x.uid === holder && x.to?.id !== w.to!.id);
      };
      const clash = puts.filter(heldByAnother);
      if (clash.length)
        throw new EngineError(
          'merge_conflict',
          `id held by another row: ${clash.map((w) => w.to!.id).join(', ')}`,
          clash.map((w) => (w.tbl === CATALOG ? { table: w.to!.id } : { table: w.table, id: w.to!.id })),
        );
      const schemaChanged = (w: Write) => w.tbl === CATALOG && w.ours && w.to && !same(w.ours.data, w.to.data);
      const migrated = writes.filter(schemaChanged).map((w) => w.uid);
      if (migrated.length) {
        await claimMigration(ctx.q, ctx.p.branch);
        await setMigratedTables(ctx.q, ctx.p.branch, migrated);
      }
      const events: Event[] = [];
      const step = async (e: Event, write: () => Promise<unknown>) => {
        await engine.path.persist(ctx, e, write);
        events.push(e);
      };
      // `via`: the id the row holds until every move of its kind is done (its own uid: a swap or a chain of renames)
      const move = (w: Write, name: string, via = w.to?.id ?? null) =>
        step(
          w.tbl === CATALOG
            ? { kind: 'table', table: w.ours!.id, to: w.to?.id ?? null }
            : { kind: 'row', table: name, id: w.ours!.id, to: w.to?.id ?? null },
          () => moveRow(ctx.q, ctx.p, w.tbl, w.ours!.id, via),
        );
      const renamed = (w: Write) => w.ours && w.to && w.ours.id !== w.to.id;
      const removal = (w: Write) => w.ours && !w.to;
      // Removals first, then renames; a rename onto an id another rename frees waits under its uid.
      const moves = async (ws: Write[], name: (tbl: string) => string) => {
        for (const w of ws.filter(removal)) await move(w, name(w.tbl));
        const frees = (w: Write) => ws.some((x) => renamed(x) && x.tbl === w.tbl && x.ours!.id === w.to!.id);
        const waiting = ws.filter((w) => renamed(w) && frees(w));
        for (const w of waiting) await move(w, name(w.tbl), w.uid);
        for (const w of ws.filter((x) => renamed(x) && !frees(x))) await move(w, name(w.tbl));
        for (const w of waiting) await moveRow(ctx.q, ctx.p, w.tbl, w.uid, w.to!.id);
      };
      const [cat, rows] = [writes.filter((w) => w.tbl === CATALOG), writes.filter((w) => w.tbl !== CATALOG)];
      await moves(cat, () => '');
      const tablePuts = cat.filter((w) => w.to);
      await writeCatalog(
        ctx.q,
        ctx.p,
        tablePuts.map((w) => ({ uid: w.uid, ...w.to! })),
      );
      const schemas = new Map((await engine.schemas.tables(ctx.q, ctx.p)).map((t) => [t.uid, t]));
      for (const w of tablePuts.filter((x) => schemas.has(x.uid)))
        await step(
          {
            kind: 'schema',
            table: w.to!.id,
            schema: schemas.get(w.uid)!.schema,
            nodes: schemas.get(w.uid)!.nodes,
            was: before.get(w.uid),
          },
          async () => {},
        );
      const name = (tbl: string) => schemas.get(tbl)?.name ?? '';
      // Rows the target added or changed since the base in a table whose schema the merge changes and that no replay
      // brought along (the logs diverged): they must match it.
      const unreplayed = (c: Changed) => migrated.includes(c.tbl) && c.to_id && !writes.some((w) => w.uid === c.uid);
      const mine = (migrated.length ? changed : []).filter(unreplayed);
      const old = mine.filter((c) => !schemas.get(c.tbl)?.check(c.to_data));
      if (old.length)
        throw new EngineError(
          'merge_conflict',
          `rows the merged schema refuses: ${old.map((c) => c.to_id).join(', ')}`,
          old.map((c) => ({ table: name(c.tbl), id: c.to_id! })),
        );
      // After the base was read; whole: no selection, and a revision (a source Draft may still change under its number).
      const whole = !opts.select && !fromDraft;
      await recordMerged(ctx.q, ctx.p, theirs, whole);
      await moves(rows, name);
      for (const tbl of new Set(rows.filter((w) => w.to).map((w) => w.tbl))) {
        if (!schemas.has(tbl))
          throw new EngineError(opts.select ? 'incomplete_selection' : 'merge_conflict', `table missing in ${branch}`, [
            { table: rows.find((w) => w.tbl === tbl)!.table },
          ]);
        const t = schemas.get(tbl)!;
        events.push(
          ...(
            await engine.path.stage(ctx, [
              {
                name: t.name,
                t,
                rows: rows.filter((w) => w.tbl === tbl && w.to).map((w) => ({ uid: w.uid, ...w.to! })),
              },
            ])
          ).events,
        );
      }
      // A target the selection leaves out: select it too.
      for (const e of events)
        await engine.path.verify(ctx, [e]).catch((x) => {
          const leftOut = x.code === 'dangling_ref' && e.kind === 'rows' && opts.select;
          throw leftOut ? new EngineError('incomplete_selection', x.message, x.subjects) : x;
        });
      await (await changeSets(ctx.q, ctx.p)).prune();
      const dup = await taken(
        ctx.q,
        ctx.p,
        writes.map((w) => w.uid),
      );
      if (dup.length)
        throw new EngineError(
          'merge_conflict',
          `id held by two rows: ${dup.map((d) => d.id).join(', ')}`,
          dup.map((d) => ({
            table: d.tbl === CATALOG ? d.id : name(d.tbl),
            ...(d.tbl === CATALOG ? {} : { id: d.id }),
          })),
        );
      const resolved = opts.resolve?.length ?? 0;
      noted('merge', () => ({ branch: ctx.p.branch, from: theirs, changes: writes.length, resolved }));
      return { done: true, result: { changes: writes.length }, ...pending() };
    },
    true,
  );
}
