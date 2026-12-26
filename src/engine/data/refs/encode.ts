// Names ↔ uids (edges.ts): `encodeNames`: the names of authored rows to uids, against the batch and the store; `readable`: uids
// to the names at the reader's point, and a digest of them in the row version.
import { createHash, randomUUID } from 'node:crypto';
import { EngineError, type Select } from '../../foundation/types/types.ts';
import type { Ctx, Table } from '../../runtime/plugin-host/plugin.ts';
import { kindOf } from '../tables/catalog.ts';
import type { Node } from '../../foundation/schema-model/tree.ts';
import { CATALOG } from '../../versioning/versions/store/versions.ts';
import type { Put } from '../../foundation/db/index.ts';
import { TABLES, fieldsOf, namedRefusal, type Edge, type Edges } from './edges.ts';

const digest = (x: unknown) => createHash('md5').update(JSON.stringify(x)).digest('hex').slice(0, 8);

// Authored rows of a batch (tables in any order): each row gets its uid first (its id held at the point, else a new
// one), then every name resolves against the batch, then the store. An id given twice, or a name nothing holds, refuses.
export async function encodeNames<T extends Table>(edges: Edges, ctx: Ctx, parts: { t: T; rows: Put[] }[]) {
  const uids = new Map<string, string>();
  const key = (table: string, id: string) => `${table}\0${id}`;
  const withReferences = parts.some(({ t }) => edges.edgesOf(t.nodes).length);
  const withFieldReferences = parts.some(({ t }) => edges.edgesOf(t.nodes).some((e) => e.of));
  const tables = withReferences ? await ctx.tables() : []; // names to resolve
  for (const { t, rows } of parts) {
    if (new Set(rows.map((r) => r.id)).size < rows.length)
      throw new EngineError('exists', `an id is given twice in one write: ${t.name}`, [{ table: t.name }]);
    const held = new Map(
      (
        await ctx.store.byId(
          t.uid,
          rows.map((r) => r.id),
        )
      ).map((r) => [r.id, r.uid]),
    );
    for (const r of rows) uids.set(key(t.name, r.id), r.uid ?? held.get(r.id) ?? randomUUID());
  }
  if (withFieldReferences) for (const f of await fieldsOf(ctx, tables)) uids.set(f.key, f.addr);
  // Names the batch does not hold, by target table, then looked up in the store.
  const want = new Map<string, Set<string>>();
  const wanted = (v: string, e: Edge, to: string) => {
    const unresolved = !uids.has(key(to, v)) && e.to.includes(to);
    if (!unresolved) return;
    if (!want.has(to)) want.set(to, new Set());
    want.get(to)!.add(v);
  };
  for (const { t, rows } of parts) for (const r of rows) edges.each(t.nodes, r.data, wanted);
  for (const [table, ids] of want) {
    const tbl = table === TABLES ? CATALOG : (tables.find((t) => t.name === table)?.uid ?? '');
    for (const r of await ctx.store.byId(tbl, [...ids]))
      if (kindOf(r.id) === 'table') uids.set(key(table, r.id), r.uid);
  }
  const missing: Select[] = [];
  const encoded = (v: string, e: Edge, to: string) => {
    const uid = e.of ? uids.get(key(`#${to}`, v)) : e.to.includes(to) && uids.get(key(to, v));
    if (uid) return uid;
    missing.push(e.of ? { table: to, path: v.split('.') } : { table: to, id: v });
    return v;
  };
  const out = parts.map(({ t, rows }) => ({
    t,
    rows: rows.map((r) => ({
      ...r,
      uid: uids.get(key(t.name, r.id)),
      data: edges.each(t.nodes, r.data, encoded, (to) => tables.find((x) => x.name === to)?.uid ?? to),
    })),
  }));
  if (missing.length) throw namedRefusal('dangling_ref', 'links to missing rows', missing);
  return out;
}

// Rows as readers see them at ctx.p: every reference shows the id its row has there; the version also covers those ids
// (a checked write is refused when any of them now names another row).
export async function readable<R extends { data: unknown; version?: string }>(
  edges: Edges,
  ctx: Ctx,
  ns: Node[],
  rows: R[],
): Promise<R[]> {
  if (!edges.edgesOf(ns).length) return rows;
  const uids = new Set<string>();
  for (const r of rows) edges.each(ns, r.data, (v) => uids.add(v));
  const withFieldReferences = edges.edgesOf(ns).some((e) => e.of);
  const names = new Map<string, string>([
    ...(await ctx.store.names([...uids])).map((n): [string, string] => [n.uid, n.id]),
    ...(await ctx.tables()).map((t): [string, string] => [t.uid, t.name]),
    ...(withFieldReferences ? await fieldsOf(ctx, await ctx.tables()) : []).map((f): [string, string] => [
      f.addr,
      f.path,
    ]),
  ]);
  return rows.map((r) => {
    const shown: string[] = [];
    const show = (v: string): string => {
      const name = names.get(v) ?? v;
      shown.push(name);
      return name;
    };
    const data = edges.each(ns, r.data, show, show);
    return { ...r, data, ...(r.version ? { version: `${r.version}.${digest(shown)}` } : {}) };
  });
}
