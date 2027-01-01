import { EngineError } from '../../../../foundation/types/index.ts';
import { format } from '../../../../foundation/schema-model/index.ts';
import { TIMES, keyAt, timeKey } from '../../../../versioning/field-sql/index.ts';
import type { Spec } from '../../../indexes/index.ts';
import type { Asked, Request } from '../types.ts';
import { TIME_KEYS, dataPath, flat, idServed, isEq, isRange, type Cond } from './conditions.ts';

// The index a query needs, with its equalities and its range on the index's fields.
export type Need = { spec: Spec; eq: Cond[]; range: Cond[] };

type Shape = { cs: any[]; sorts: any[]; data: Cond[]; eq: Cond[]; range: Cond[]; sort?: string };

export const refuse = (why = 'no single index serves the query'): never => {
  throw new EngineError('scan_refused', `a big table: ${why}`);
};

// An entry as `x-indexes` declares it: a time by its name, a data path as a list.
export const entryOf = (s: Spec) =>
  JSON.stringify({ fields: s.fields.map((f) => TIMES.find((t) => timeKey(t).path === f.path) ?? f.path.split('.')) });

// Undefined: no index is needed, the table is read in id order.
export function neededIndex(schema: object, { request, count }: Asked): Need | undefined {
  const shape = shapeOf(request, !!count);
  const fields = indexedPaths(shape);
  if (!fields.length) {
    return undefined;
  }
  const spec: Spec = { kind: 'ordered', fields: fields.map((p) => keyOf(schema, p)) };
  const { eq, range, sort } = shape;
  if (range.length && range[0].path !== sort) {
    refuse(`needs index ${entryOf(spec)} and a sort on its last field`);
  }

  return { spec, eq, range };
}

// Equalities in any order, then the range or sort key in place.
export function serves(s: Spec, need: Need): boolean {
  const n = need.eq.length;
  const head = (x: Spec) => JSON.stringify(signature(x).slice(0, n).sort());
  if (s.kind !== 'ordered' || head(s) !== head(need.spec)) {
    return false;
  }

  return signature(need.spec)
    .slice(n)
    .every((p, i) => signature(s)[n + i] === p);
}

const signature = (s: Spec) => s.fields.map((f) => `${f.path}:${f.type}`);

function shapeOf(query: Request, counted: boolean): Shape {
  const cs = flat(query.where) ?? refuse();
  const sorts = [query.orderBy ?? []].flat().filter((o: any) => !o.id) as any[];
  const data: Cond[] = cs.filter((c) => !c.id);
  const eq = data.filter(isEq);
  const range = data.filter(isRange);
  const shape = { cs, sorts, data, eq, range, sort: sortedPath(query, sorts, range, counted) };
  if (sortsUnservable(query, shape) || conditionsUnservable(shape)) {
    refuse();
  }

  return shape;
}

// A count has no order: its range alone is served.
function sortedPath(query: Request, sorts: any[], range: Cond[], counted: boolean): string | undefined {
  if (query.by) {
    return format(query.by.keys);
  }
  if (sorts[0]) {
    return sortPath(sorts[0]);
  }
  if (counted) {
    return range[0]?.path;
  }

  return undefined;
}

// Checked: a sort is by data or a time.
const sortPath = (o: any) => (o.data ? dataPath(o.data) : timeKey(TIMES.find((t) => t in o)!).path);

const sortsUnservable = (query: Request, { sorts, data }: Shape) =>
  (query.by && data.length) || sorts.length > 1 || sorts[0]?.data?.aggregation;

function conditionsUnservable({ cs, data, eq, range, sort }: Shape): boolean {
  if (eq.length + range.length < data.length || new Set(range.map((c) => c.path)).size > 1) {
    return true;
  }

  return !cs.every((c) => !c.id || (idServed(c.id) && !data.length && !sort));
}

// A sort on an equality is free.
function indexedPaths({ eq, range, sort }: Shape): string[] {
  const paths = eq.map((c) => c.path);
  const keyedLast = range[0] || (sort && !eq.some((c) => c.path === sort));
  if (keyedLast) {
    paths.push(range[0]?.path ?? sort!);
  }

  return paths;
}

const keyOf = (schema: object, path: string) =>
  TIME_KEYS.find((k) => k.path === path) ?? keyAt(schema, path) ?? refuse(`not an indexable field: ${path}`);
