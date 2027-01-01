import { EngineError } from '../../../foundation/types/index.ts';
import { under } from '../../../foundation/row-data/index.ts';
import type { Node } from '../../../foundation/schema-model/index.ts';
import type { Ctx, Table } from '../../../runtime/plugin-host/index.ts';
import { uidOf, type Edges, seq } from '../../refs/index.ts';
import { LOGIC, pathSegments } from './language.ts';
import type { By, Request } from './types.ts';

type Edge = ReturnType<Edges['edgesOf']>[number];

type Resolving = { es: Edge[]; ctx: Ctx };

const NAME_OPS = ['equals', 'in', 'not', 'notIn'];

const SORT_OPS = ['direction'];

// An array index as '*'.
const keysOf = (p: string | string[]) => pathSegments(p).map((k) => (/^(-?\d+|last)$/.test(k) ? '*' : k));

// Conditions on a reference compare names, resolved once to the uids stored; a sort by one scalar link sorts by the
// names of its targets.
export async function compileQuery(edges: Edges, ctx: Ctx, ns: Node[], qy: Request): Promise<Request> {
  const es = edges.edgesOf(ns);
  const sort = linkSortOf(es, qy);
  const by = sort && (await byLink(es, ctx, sort));
  const asked = { ...qy };
  const where = await resolvedWhere({ es, ctx }, qy.where);
  if (!by) {
    return { ...asked, where };
  }

  return { ...asked, where, orderBy: [], by };
}

function referenceAt(es: Edge[], f: any, ops: string[]): Edge | undefined {
  const k = keysOf(f.path);
  const hit = es.filter((e) => under(e.keys, k) || under(k, e.keys));
  const wholeRowSearch = !k.length && Object.keys(f).every((o) => /^(path|search)/.test(o));
  if (!hit.length || wholeRowSearch) {
    return undefined;
  }
  if (readsPastTheReference(hit, k, f, ops)) {
    throw new EngineError('unsupported', `query on a reference: ${[f.path].flat().join('.')}`);
  }

  return hit[0];
}

function readsPastTheReference(hit: Edge[], k: string[], f: object, ops: string[]) {
  const [e] = hit;
  if (hit.length > 1 || e.target.startsWith('#') || e.keys.join() !== k.join() || k.includes('*')) {
    return true;
  }

  return Object.keys(f).some((o) => !['path', ...ops].includes(o));
}

type LinkSort = { data: { path: string; direction?: string } };

function linkSortOf(es: Edge[], qy: Request): LinkSort | undefined {
  const orders = [qy.orderBy ?? []].flat() as any[];
  const sorted = orders.filter((o) => o.data && referenceAt(es, o.data, SORT_OPS));
  if (sorted.length > 0 && (orders.length > 1 || referenceAt(es, sorted[0].data, SORT_OPS)!.pair)) {
    throw new EngineError('unsupported', 'a sort by a reference: one scalar link, the only sort key');
  }

  return sorted[0];
}

async function byLink(es: Edge[], ctx: Ctx, o: LinkSort): Promise<By> {
  const tbl = (await uidOf(ctx, referenceAt(es, o.data, SORT_OPS)!.target))!;

  return { tbl, keys: keysOf(o.data.path), direction: o.data.direction ?? 'asc' };
}

async function resolvedWhere(r: Resolving, w: any): Promise<any> {
  if (Array.isArray(w)) {
    return seq(w, (x) => resolvedWhere(r, x));
  }
  if (!w || typeof w !== 'object') {
    return w;
  }

  return Object.fromEntries(await seq(Object.entries(w), (clause) => resolvedClause(r, clause)));
}

async function resolvedClause(r: Resolving, [k, x]: [string, any]) {
  if (k === 'data') {
    return [k, await resolvedCondition(r, x)];
  }
  if (LOGIC.includes(k)) {
    return [k, await resolvedWhere(r, x)];
  }

  return [k, x];
}

async function resolvedCondition({ es, ctx }: Resolving, f: any) {
  const e = referenceAt(es, f, NAME_OPS);
  const tables = await ctx.tables();
  if (!e) {
    return f;
  }
  const out: any = {};
  // One query at a time on the transaction's client.
  for (const [o, x] of Object.entries(f)) {
    if (o === 'path') {
      out[o] = x;
    } else {
      out[o] = Array.isArray(x)
        ? await seq(x, (v) => storedName(ctx, e, tables, v))
        : await storedName(ctx, e, tables, x);
    }
  }

  return out;
}

// A name (a pair: {table, row}) as the stored value; one no row holds: '#name'.
async function storedName(ctx: Ctx, e: Edge, tables: Table[], x: any) {
  if (x === null) {
    return x;
  }
  if (!e.pair) {
    return (await rowNamed(ctx, e, tables, [e.target, x])).row;
  }
  const to = x?.table;
  const { table, row } = await rowNamed(ctx, e, tables, [to, x?.row]);

  return { table: table?.uid ?? `#${to}`, row };
}

async function rowNamed(ctx: Ctx, e: Edge, tables: Table[], [to, id]: [string, unknown]) {
  const table = tables.find((y) => y.name === to && e.to.includes(to));
  const [r] = table && typeof id === 'string' ? await ctx.store.byId(table.uid, [id]) : [];

  return { table, row: r?.uid ?? `#${id}` };
}
