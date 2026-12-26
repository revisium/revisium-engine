// A query (also `find`, a bulk filter) against the schema at the point: a predicate on a scalar link (equals, in, not,
// notIn, null) compares names, resolved once to uids (an unknown name: a value no row holds); a sort by one scalar link,
// alone, sorts by the names (store/query.ts joins the target). Anything else that reaches into or above a reference,
// or below an array index, is unsupported, naming the path. Search sees stored values.
import { EngineError, type Query } from '../../foundation/types/types.ts';
import { seq, under } from '../../foundation/kit/data.ts';
import type { Ctx } from '../../runtime/plugin-host/plugin.ts';
import type { Node } from '../../foundation/schema-model/tree.ts';
import { uidOf, type Edges } from '../refs/edges.ts';
import { pathSegments } from './store/query.ts';

// A filter's path as keys, an array index as '*'.
function keysOf(p: string | string[]) {
  return pathSegments(p).map((k) => (/^(-?\d+|last)$/.test(k) ? '*' : k));
}

export async function compileQuery(edges: Edges, ctx: Ctx, ns: Node[], qy: Query) {
  const es = edges.edgesOf(ns);
  const edge = (f: any, ops: string[]) => {
    const k = keysOf(f.path);
    const hit = es.filter((e) => under(e.keys, k) || under(k, e.keys));
    const wholeRowSearch = !k.length && Object.keys(f).every((o) => /^(path|search)/.test(o));
    if (!hit.length || wholeRowSearch) return undefined;
    const unsupported =
      hit.length > 1 ||
      hit[0].target.startsWith('#') ||
      hit[0].keys.join() !== k.join() ||
      k.includes('*') ||
      Object.keys(f).some((o) => !['path', ...ops].includes(o));
    if (unsupported) throw new EngineError('unsupported', `query on a reference: ${[f.path].flat().join('.')}`);
    return hit[0];
  };
  const data = async (f: any) => {
    const e = edge(f, ['equals', 'in', 'not', 'notIn']);
    const tables = await ctx.tables();
    if (!e) return f;
    // A name (a pair: {table, row}) as the stored value; one no row holds: '#name'.
    const one = async (x: any) => {
      if (x === null) return x;
      const [to, id] = e.pair ? [x?.table, x?.row] : [e.target, x];
      const t = tables.find((y) => y.name === to && e.to.includes(to));
      const [r] = t && typeof id === 'string' ? await ctx.store.byId(t.uid, [id]) : [];
      const uid = r?.uid ?? `#${id}`;
      return e.pair ? { table: t?.uid ?? `#${to}`, row: uid } : uid;
    };
    const out: any = {}; // one query at a time on the transaction's client
    for (const [o, x] of Object.entries(f)) {
      if (o === 'path') out[o] = x;
      else out[o] = Array.isArray(x) ? await seq(x, one) : await one(x);
    }
    return out;
  };
  const clause = async ([k, x]: [string, any]) => {
    if (k === 'data') return [k, await data(x)];
    if (['AND', 'OR', 'NOT'].includes(k)) return [k, await where(x)];
    return [k, x];
  };
  const where = async (w: any): Promise<any> => {
    if (Array.isArray(w)) return seq(w, where);
    const isObject = w && typeof w === 'object';
    return isObject ? Object.fromEntries(await seq(Object.entries(w), clause)) : w;
  };
  const orders = [qy.orderBy ?? []].flat() as any[];
  const byReference = (o: any) => o.data && edge(o.data, ['direction']);
  const sorted = orders.filter(byReference);
  const unsupportedSort = sorted.length > 0 && (orders.length > 1 || edge(sorted[0].data, ['direction'])!.pair);
  if (unsupportedSort)
    throw new EngineError('unsupported', 'a sort by a reference: one scalar link, the only sort key');
  const by = sorted[0] && {
    tbl: (await uidOf(ctx, edge(sorted[0].data, ['direction'])!.target))!,
    keys: keysOf(sorted[0].data.path),
    direction: sorted[0].data.direction ?? 'asc',
  };
  return { ...qy, where: await where(qy.where), ...(by ? { orderBy: [], by } : {}) };
}
