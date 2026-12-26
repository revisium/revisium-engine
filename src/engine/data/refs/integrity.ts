// Integrity of references (edges.ts): referrers and counts at the point; the hooks (lock → write → verify by uid and
// table; the reaction to a change of a target: remove: the removal policy, rename: only reads of names are recomputed;
// the rules of a reference node in a schema); what a partial commit or revert leaves broken; the value index specs.
import {
  EngineError,
  type Backlink,
  type LinkFrom,
  type Paging,
  type Path,
  type Select,
} from '../../foundation/types/types.ts';
import { FIRST_N, seq, uniq } from '../../foundation/kit/data.ts';
import type { Ctx, Event, Moved, Plugin, Table } from '../../runtime/plugin-host/plugin.ts';
import { format, nodes, rewith } from '../../foundation/schema-model/tree.ts';
import { valuePath } from '../reads/store/reads.ts';
import type { Spec } from '../indexes/store/indexes.ts';
import { CATALOG } from '../../versioning/versions/store/versions.ts';
import { PROBE, type Derivation, type Write } from '../derive/dependants.ts';
import { FIELDS, TABLES, fieldsOf, namedRefusal, repair, uidOf, type Edge, type Edges, type Target } from './edges.ts';
import { readable } from './encode.ts';
import { catalog } from '../tables/catalog.ts';

type Stored = { uid: string; id: string; data: any };
type Of<K extends Event['kind']> = Extract<Event, { kind: K }>;

// Referrers of the row that holds `id` in table `target` at the point, ordered by (table, id, path).
export const referrers = async (
  edges: Edges,
  ctx: Ctx,
  target: string,
  id: string,
  { after, limit = 100 }: Paging<Backlink> = {},
) => {
  const [row] = await ctx.store.byId((await uidOf(ctx, target)) ?? '', [id]);
  return row ? ctx.store.referrers(await edges.into(ctx, target), row.uid, after, limit) : [];
};

// Referring rows per field (up to `upTo + 1`), and every reference a row holds with its concrete path, names as at the point.
export const counts = async (edges: Edges, ctx: Ctx, target: string, id: string, upTo?: number) => {
  const [row] = await ctx.store.byId((await uidOf(ctx, target)) ?? '', [id]);
  const cap = upTo === undefined ? undefined : upTo + 1;
  return row ? (await ctx.store.counts(await edges.into(ctx, target), row.uid, cap)).filter((c) => c.rows) : [];
};
export const references = async (edges: Edges, ctx: Ctx, table: string, field?: Path, page: Paging<Backlink> = {}) =>
  field === undefined
    ? referrers(edges, ctx, TABLES, table, page)
    : ctx.store.referrers(
        await edges.into(ctx, FIELDS),
        (await fieldsOf(ctx, await ctx.tables())).find((f) => f.key === `#${table}\0${format(field)}`)?.addr ?? '',
        page.after,
        page.limit,
      );
export async function linksFrom(edges: Edges, ctx: Ctx, table: string, id: string) {
  const t = (await ctx.tables()).find((x) => x.name === table);
  const [row] = t ? await readable(edges, ctx, t.nodes, await ctx.store.byId(t.uid, [id])) : [];
  const out: LinkFrom[] = [];
  if (row) edges.each(t!.nodes, row.data, (v, _, to, at) => out.push({ path: at, table: to, id: v }));
  return out;
}

// Stored targets that are no live row of their table at the point (a uid gone, or of another table).
async function absent(ctx: Ctx, groups: Target[]) {
  const missing: Select[] = [];
  const tables = groups.some((g) => g.ids.length) ? await ctx.tables() : [];
  for (const g of groups.filter((x) => x.ids.length)) {
    const matches = (x: { name: string; uid: string }) => x.name === g.table || x.uid === g.table;
    const t = g.table === TABLES ? { name: TABLES, uid: CATALOG } : tables.find(matches);
    const allowed = t && (!g.to || g.to.includes(t.name));
    missing.push(
      ...(allowed ? await ctx.store.absent(t.uid, g.ids) : g.ids).map((id) => ({ table: t?.name ?? g.table, id })),
    );
  }
  return missing;
}
async function verify(ctx: Ctx, groups: Target[]) {
  const gone = await absent(ctx, groups);
  const last = new Map(
    gone.length ? (await ctx.store.lastNames(gone.map((m) => m.id!))).map((n) => [n.uid, n.id]) : [],
  );
  const missing = gone.map((m) => ({ ...m, id: last.get(m.id!) ?? m.id })); // a target removed meanwhile: its last id
  if (missing.length) throw namedRefusal('dangling_ref', 'links to missing rows', missing);
}

// The hooks of references, first in the write path after the built-ins check (api/context.ts): `write` repairs referrers,
// `derived` recomputes dependants.
export function integrity(edges: Edges, write: Write, derived: Derivation) {
  // The stored rows before a change of a row (its uid; also the old membership of a table some field aggregates backwards).
  const old = new WeakMap<Event, Stored[]>();
  const dropped = new WeakMap<Event, Table>();
  async function before(ctx: Ctx, e: Event) {
    const tableUid = async () => (await uidOf(ctx, e.table))!;
    if (e.kind === 'rows') await ctx.lock(edges.targets(e.nodes, e.rows).flatMap((g) => g.ids));
    if (e.kind === 'row') old.set(e, await ctx.store.byId(await tableUid(), [e.id]));
    const rowRemoved = e.kind === 'row' && e.to === null;
    const repairs = rowRemoved && (await edges.into(ctx, e.table)).some((f) => f.on !== 'restrict');
    if (repairs) await ctx.lock(null); // no writer in between
    if (rowRemoved)
      await ctx.lock(
        old.get(e)!.map((r) => r.uid),
        true,
      );
    const tableRemoved = e.kind === 'table' && e.to === null;
    if (tableRemoved)
      dropped.set(
        e,
        (await ctx.tables()).find((t) => t.name === e.table)!,
      );
    if (e.kind === 'table')
      await ctx.lock(
        [e.table, e.to].flatMap((x) => (x === null ? [] : [`#${x}`])),
        true,
      );
    if (e.kind === 'schema') await ctx.lock(edges.edgesOf(e.nodes).map((f) => `#${f.target}`));
    const readBackwards = e.kind === 'rows' && (await derived.readEdges(ctx)).some((u) => u.back?.table === e.table);
    if (readBackwards)
      old.set(
        e,
        e.before ??
          (await ctx.store.byId(
            await tableUid(),
            e.rows.map((r) => r.id),
          )),
      );
  }

  async function after(ctx: Ctx, e: Event) {
    if (e.kind === 'rows') await rowsWritten(ctx, e);
    if (e.kind === 'row') await rowChanged(ctx, e);
    if (e.kind === 'table') await tableChanged(ctx, e);
    if (e.kind === 'schema') await schemaChanged(ctx, e);
  }

  async function rowsWritten(ctx: Ctx, e: Of<'rows'>) {
    await verify(ctx, edges.targets(e.nodes, e.rows));
    await derived.propagate(ctx, e.table, [...(old.get(e) ?? []), ...e.rows]);
  }

  // A renamed or removed row; `before`: rows removed together (features/rows/write.ts replace).
  async function rowChanged(ctx: Ctx, e: Of<'row'>) {
    const was = old.get(e) ?? e.before ?? [];
    if (!was.length) return;
    const isRemoval = e.to === null;
    if (isRemoval)
      await removed(
        ctx,
        e.table,
        e.id,
        was.map((r) => r.uid),
      );
    await derived.propagate(ctx, e.table, was, !isRemoval);
  }

  async function tableChanged(ctx: Ctx, e: Of<'table'>) {
    if (e.to === null) {
      const by = [...new Set((await edges.into(ctx, e.table)).map((f) => f.table))];
      if (by.length)
        throw new EngineError(
          'in_use',
          `table ${e.table} is linked from ${by.join(', ')}`,
          by.map((table) => ({ table })),
        );
      await removed(ctx, TABLES, e.table, [
        dropped.get(e)!.uid,
        ...(await fieldsOf(ctx, [dropped.get(e)!])).map((f) => f.addr),
      ]); // the table and its fields
      return;
    }
    // links name tables: every catalog document (a table's, a definition's, used or not) is rewritten where one does
    const renamed = (to: string) => (to === e.table ? e.to! : to);
    const retarget = (raw: object) =>
      rewith(raw, edges.kinds.get('value') ?? [], (a) => ({
        ...a,
        to: Array.isArray(a.to) ? a.to.map(renamed) : renamed(a.to),
      }));
    for (const r of (await catalog(ctx.q, ctx.p)).content)
      if (JSON.stringify(retarget(r.data.schema)) !== JSON.stringify(r.data.schema))
        await ctx.setSchema(r.id, retarget);
  }

  async function schemaChanged(ctx: Ctx, e: Of<'schema'>) {
    const names = new Set([e.table, TABLES, FIELDS, ...(await ctx.tables()).map((t) => t.name)]);
    for (const f of edges.edgesOf(e.nodes)) await checkReferenceNode(ctx, e, f, names);
    if (!e.was) return;
    // fields gone from the table's tree (a definition's: per using table): their references react
    const uid = (await uidOf(ctx, e.table))!;
    const now = new Set((await fieldsOf(ctx, [{ name: e.table, uid, nodes: e.nodes }])).map((f) => f.addr));
    await removed(
      ctx,
      FIELDS,
      e.table,
      (await fieldsOf(ctx, [{ name: e.table, uid, nodes: e.was }])).map((f) => f.addr).filter((a) => !now.has(a)),
    );
  }

  // The rules of a reference node in a schema: its tables exist; its removal policy fits its place; a field reference's
  // `of` names a table reference; a default names a row.
  async function checkReferenceNode(ctx: Ctx, e: Of<'schema'>, f: Edge, names: Set<string>) {
    valuePath(f.path);
    for (const to of f.to)
      if (!names.has(to))
        throw new EngineError('dangling_ref', `${e.table}.${f.field} links to a missing table: ${to}`, [{ table: to }]);
    const s = f.schema;
    const policyFits: Record<string, boolean> = {
      restrict: true,
      clear: [s.type].flat().includes('null'),
      'remove-item': f.keys.includes('*'),
    };
    if (!policyFits[f.on])
      throw new EngineError(
        'unsupported',
        `onRemove ${f.on} at ${e.table}.${f.field}: clear needs nullable, remove-item an array item`,
      );
    const namedByOf = (x: Edge) => x.target === TABLES && !x.of && x.keys.join() === f.of;
    const ofNamesNoTableReference = f.to.includes(FIELDS) && !edges.edgesOf(e.nodes).some(namedByOf);
    if (ofNamesNoTableReference)
      throw new EngineError(
        'unsupported',
        `of names a top-level table reference of the same table: ${e.table}.${f.field}`,
      );
    const d = s.default;
    const [to, id] = f.pair ? [d?.table, d?.row] : [f.target, d]; // a default is a write ('' = none, as for any string)
    const linkingDefault = d != null && d !== '' && !f.of;
    if (!linkingDefault) return;
    const targetHeld = f.to.includes(to) && (await ctx.store.byId((await uidOf(ctx, to)) ?? '', [id])).length > 0;
    if (!targetHeld)
      throw new EngineError(
        'dangling_ref',
        `the default of ${e.table}.${f.field} links to a missing row: ${to}/${id}`,
        [{ table: to, id }],
      );
  }

  // A removed row's surviving referrers (rows removed with it are gone already): restrict refuses naming them; clear and
  // remove-item patch each referring row once, through the write path (validated whole, its formulas follow).
  async function removed(ctx: Ctx, table: string, id: string, uids: string[]) {
    const es = await edges.into(ctx, table);
    const left = (await seq(uids, (u) => ctx.store.referrers(es, u, undefined, PROBE + 1))).flat();
    const restricts = (b: Backlink) =>
      es.some((f) => f.table === b.table && f.path === format(b.path) && f.on === 'restrict');
    const stuck = left.filter(restricts);
    if (stuck.length)
      throw new EngineError(
        'in_use',
        `${table}/${id} is linked`,
        uniq(stuck.map((b) => ({ table: b.table, id: b.id }))),
      );
    if (left.length > PROBE)
      throw new EngineError(
        'too_large',
        `${table}/${id}: ${(await ctx.store.counts(es, uids[0])).reduce((n, c) => n + c.rows, 0)} rows to repair, over ${PROBE}`,
      );
    const holds = (v: any) => uids.includes(v) || uids.includes(v?.row);
    const tables = await ctx.tables();
    for (const name of new Set(left.map((b) => b.table))) {
      const rows = await ctx.store.byId(
        tables.find((t) => t.name === name)!.uid,
        left.filter((b) => b.table === name).map((b) => b.id),
      );
      await write(ctx, [
        {
          name,
          rows: rows.map((r) => ({
            id: r.id,
            uid: r.uid,
            data: es.filter((f) => f.table === name).reduce(repair(holds), r.data),
          })),
        },
      ]);
    }
  }

  // A move of a top-level field renames the `of` of every field reference that names it, in the same step.
  async function prepare(_: Ctx, e: Event) {
    if (e.kind === 'schema')
      for (const o of e.ops ?? []) {
        const topLevelMove = o.op === 'move' && o.path.length === 1 && o.to.length === 1;
        if (!topLevelMove) continue;
        e.schema = rewith(e.schema, edges.kinds.get('field') ?? [], (a) =>
          a.of === o.path[0] ? { ...a, of: o.to[0] } : a,
        );
      }
  }

  // After a partial commit (other = the Draft) or revert (other = the Head), the state at ctx.p must be valid: every
  // target of a moved row is there, nothing refers to a row that left, declarations name tables that are there. A rename
  // changes no reference. Each gap names what to select too.
  async function checkPartial(ctx: Ctx, moved: Moved[], other: Ctx) {
    const add: Select[] = [];
    const tables = await ctx.tables();
    const movedRowsOf = (tbl: string) => moved.filter((m) => m.tbl === tbl && m.id !== null).map((m) => m.uid);
    for (const t of tables) {
      const uids = movedRowsOf(t.uid);
      const targetsGone = uids.length ? await absent(ctx, edges.targets(t.nodes, await ctx.store.byUid(uids))) : [];
      const gone = targetsGone.filter((g) => !moved.some((m) => m.uid === g.id)); // a moved removal: named by its referrers below
      const ids = gone.map((g) => g.id!);
      const names = new Map((await other.store.names(ids)).map((n) => [n.uid, n.id]));
      add.push(...gone.map((g) => ({ table: g.table, id: names.get(g.id!) ?? g.id })));
    }
    for (const m of moved.filter((x) => x.id === null))
      // a removed row, or table
      add.push(
        ...(
          await ctx.store.referrers(
            await edges.into(ctx, m.tbl === CATALOG ? TABLES : m.table),
            m.uid,
            undefined,
            FIRST_N,
          )
        ).map((b) => ({ table: b.table, id: b.id })),
      );
    // A field address no table has at the point, held by a moved row (select its table too) or by a row of a moved table (select the row).
    const live = new Set((await fieldsOf(ctx, tables)).map((f) => f.addr));
    const cats = moved.filter((m) => m.tbl === CATALOG).map((m) => m.uid);
    for (const t of tables)
      for (const f of edges.edgesOf(t.nodes).filter((x) => x.of))
        for (const r of [
          ...(await ctx.store.byUid(movedRowsOf(t.uid))),
          ...(await ctx.store.byValue(t.uid, [f.of!], cats)),
        ]) {
          const rowMoved = moved.some((m) => m.uid === r.uid);
          const gap = rowMoved
            ? { table: tables.find((x) => x.uid === r.data[f.of!])?.name ?? r.data[f.of!] }
            : { table: t.name, id: r.id };
          edges.each(t.nodes, r.data, (v, e) => {
            const addressGone = e === f && !live.has(v);
            if (addressGone) add.push(gap);
          });
        }
    const renamedTable = (m: Moved) => m.tbl === CATALOG && m.was !== null && m.was !== m.id;
    for (const m of moved.filter(renamedTable))
      add.push(...[...new Set((await edges.into(ctx, m.was!)).map((f) => f.table))].map((table) => ({ table })));
    // A table or field reference's target (`#tables`, `#fields`) is the catalog: always there.
    const targetMissing = (f: Edge) => !f.target.startsWith('#') && !tables.some((x) => x.name === f.target);
    for (const t of tables.filter((x) => moved.some((m) => m.uid === x.uid)))
      for (const f of edges.edgesOf(t.nodes).filter(targetMissing)) add.push({ table: f.target });
    if (add.length) throw namedRefusal('incomplete_selection', 'select also', add);
  }
  return { keyword: '', prepare, before, after, checkPartial } as Plugin;
}

// The value index of each reference field (store/indexes.ts).
export const specs = (edges: Edges, schema: object): Spec[] =>
  edges
    .edgesOf(nodes(schema))
    .map((f) => ({ kind: f.path.includes('[]') ? 'set' : 'ordered', fields: [{ path: f.path, type: 'text' }] }));
