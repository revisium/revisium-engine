import { randomUUID } from 'node:crypto';
import { EngineError, type Select } from '../../foundation/types/types.ts';
import type { Put } from '../../foundation/db/index.ts';
import type { Ctx, Table } from '../../runtime/plugin-host/index.ts';
import { CATALOG } from '../../versioning/versions/index.ts';
import { kindOf } from '../tables/index.ts';
import { TABLES, fieldsOf } from './addresses.ts';
import type { Edge, Edges } from './edges.ts';
import { namedRefusal } from './refusals.ts';

type Part<T> = { t: T; rows: Put[] };

// What the names of a batch resolve to: `uids` by table and id (or field key), and the tables at the point.
type Names = { uids: Map<string, string>; tables: Table[] };

const key = (table: string, id: string) => `${table}\0${id}`;

export async function encodeNames<T extends Table>(edges: Edges, ctx: Ctx, parts: Part<T>[]) {
  const withReferences = parts.some(({ t }) => edges.edgesOf(t.nodes).length);
  const withFieldReferences = parts.some(({ t }) => edges.edgesOf(t.nodes).some((e) => e.of));
  const tables = withReferences ? await ctx.tables() : [];
  const names = { uids: await uidsOfRows(ctx, parts), tables };
  if (withFieldReferences) {
    for (const f of await fieldsOf(ctx, tables)) {
      names.uids.set(f.key, f.addr);
    }
  }
  await resolveHeld(ctx, names, namesOutsideBatch(edges, parts, names.uids));
  return encodeParts(edges, parts, names);
}

// A row keeps its uid, else takes the uid of the row holding its id at the point, else a new one.
async function uidsOfRows<T extends Table>(ctx: Ctx, parts: Part<T>[]) {
  const uids = new Map<string, string>();
  for (const { t, rows } of parts) {
    if (new Set(rows.map((r) => r.id)).size < rows.length) {
      throw new EngineError('exists', `an id is given twice in one write: ${t.name}`, [{ table: t.name }]);
    }
    const ids = rows.map((r) => r.id);
    const held = new Map((await ctx.store.byId(t.uid, ids)).map((r) => [r.id, r.uid]));
    for (const r of rows) {
      uids.set(key(t.name, r.id), r.uid ?? held.get(r.id) ?? randomUUID());
    }
  }

  return uids;
}

function namesOutsideBatch<T extends Table>(edges: Edges, parts: Part<T>[], uids: Map<string, string>) {
  const want = new Map<string, Set<string>>();
  const wanted = (v: string, e: Edge, to: string) => {
    const unresolved = !uids.has(key(to, v)) && e.to.includes(to);
    if (!unresolved) {
      return;
    }
    if (!want.has(to)) {
      want.set(to, new Set());
    }
    want.get(to)!.add(v);
  };
  for (const { t, rows } of parts) {
    for (const r of rows) {
      edges.each(t.nodes, r.data, wanted);
    }
  }

  return want;
}

async function resolveHeld(ctx: Ctx, { uids, tables }: Names, want: Map<string, Set<string>>) {
  for (const [table, ids] of want) {
    const tbl = table === TABLES ? CATALOG : (tables.find((t) => t.name === table)?.uid ?? '');
    for (const r of await ctx.store.byId(tbl, [...ids])) {
      if (kindOf(r.id) === 'table') {
        uids.set(key(table, r.id), r.uid);
      }
    }
  }
}

function encodeParts<T extends Table>(edges: Edges, parts: Part<T>[], { uids, tables }: Names) {
  const missing: Select[] = [];
  const encoded = (v: string, e: Edge, to: string) => {
    const uid = e.of ? uids.get(key(`#${to}`, v)) : e.to.includes(to) && uids.get(key(to, v));
    if (uid) {
      return uid;
    }
    missing.push(e.of ? { table: to, path: v.split('.') } : { table: to, id: v });
    return v;
  };
  const tableUid = (to: string) => tables.find((x) => x.name === to)?.uid ?? to;
  const out = parts.map(({ t, rows }) => ({
    t,
    rows: rows.map((r) => ({
      ...r,
      uid: uids.get(key(t.name, r.id)),
      data: edges.each(t.nodes, r.data, encoded, tableUid),
    })),
  }));
  if (missing.length) {
    throw namedRefusal('dangling_ref', 'links to missing rows', missing);
  }

  return out;
}
