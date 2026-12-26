// Use and refusal of indexes. A big table (more than `scanLimit` versions) serves a query only when one ready
// ordered index covers it: equalities on its leading fields (any order), then a range with the sort on the next field
// (a count takes no sort: its range alone), or the sort alone; or conditions on the id only. Anything else is
// `scan_refused`, naming the entry that would serve it and its state when there is one; a sort by a scalar link needs
// its link index and no conditions. Set conditions and searches are refused there (not supported on a big table).
// A served query gets the implied predicates of the key rule (a key is a total, monotone image of the value) beside
// the library's, never instead of them.
import sql, { join, raw, type Sql } from 'sql-template-tag';
import { parseJsonPath } from '@revisium/prisma-pg-json';
import { EngineError, type Query } from '../../foundation/types/types.ts';
import { format } from '../../foundation/schema-model/tree.ts';
import { TEXT_WIDTH, TIMES, keyAt, keyExpression, timeKey, type Key } from '../../versioning/keys/index.ts';
import { indexStates, type Spec } from '../indexes/index.ts';
import { constant } from '../../foundation/db/store/fragments.ts';
import { versionsUpTo, type By } from './store/query.ts';
import type { Q } from '../../foundation/db/store.ts';

const BOUND: Record<string, string> = { gt: '>=', gte: '>=', lt: '<=', lte: '<=' }; // non-strict: the key is lossy
const big = new Set<string>(); // `limit table` of tables found big (versions are never fewer later)
type Cond = Record<string, any> & { path: string };

const refuse = (why = 'no single index serves the query'): never => {
  throw new EngineError('scan_refused', `a big table: ${why}`);
};
const ops = (c: object) => Object.keys(c).filter((k) => k !== 'path');
const image = (k: Key, v: unknown) =>
  k.type === 'number' ? sql`${Number(v)}::float8` : sql`left(${String(v)}, ${constant(TEXT_WIDTH)}) collate "C"`;
// An entry as `x-indexes` declares it: a time by its name, a data path as a list.
const entryOf = (s: Spec) =>
  JSON.stringify({ fields: s.fields.map((f) => TIMES.find((t) => timeKey(t).path === f.path) ?? f.path.split('.')) });
const isEq = (c: Cond) =>
  !c.path.includes('[]') && ops(c).join() === 'equals' && ['string', 'number', 'boolean'].includes(typeof c.equals);
const isRange = (c: Cond) => !c.path.includes('[]') && ops(c).every((o) => o in BOUND);
const idServed = (c: any) => ops(c).every((o) => ['equals', 'in', 'startsWith', ...Object.keys(BOUND)].includes(o));

// The table holds more than `limit` versions: a bounded count, cached once true.
async function isBig(q: Q, tbl: string, limit: number) {
  const known = big.has(`${limit} ${tbl}`) || !Number.isFinite(limit);
  if (!known && (await versionsUpTo(q, tbl, limit + 1)) > limit) big.add(`${limit} ${tbl}`);
  return big.has(`${limit} ${tbl}`);
}

// A row's time (`createdAt`, `updatedAt`) is a field of its own: its column's key and that key's path.
const TIME_KEYS = TIMES.map(timeKey);
const dataPath = (d: { path: string | string[] }) => format(parseJsonPath(d.path));
const sortPath = (o: any) => (o.data ? dataPath(o.data) : timeKey(TIMES.find((t) => t in o)!).path); // checked: data or a time
const keyOf = (schema: object, path: string) =>
  TIME_KEYS.find((k) => k.path === path) ?? keyAt(schema, path) ?? refuse(`not an indexable field: ${path}`);

// The conditions of a `where` that is an AND of field conditions (`data`, `id`, the times); null for anything else (OR,
// NOT, …, a data path spelt as a time's key).
function flat(w: any): any[] | null {
  if (!w) return [];
  const parts = [w.AND ?? []].flat().map(flat);
  const own = [
    ...(w.data ? [{ ...w.data, path: dataPath(w.data) }] : []),
    ...TIMES.filter((t) => w[t]).map((t) => ({ ...w[t], path: timeKey(t).path })),
    ...(w.id ? [{ id: w.id }] : []),
  ];
  const spelledAsTime = w.data && TIME_KEYS.some((k) => k.path === dataPath(w.data));
  const other = Object.keys(w).some((k) => !['AND', 'data', 'id', ...TIMES].includes(k)) || parts.includes(null);
  return other || spelledAsTime ? null : [...own, ...parts.flat()];
}

// Serves a query on table `tbl` (its schema and index specs) or refuses it; returns the implied predicates of a served one.
export async function served(
  q: Q,
  tbl: string,
  schema: object,
  specs: Spec[],
  query: Query & { by?: By },
  limit: number,
  counted = false,
): Promise<Sql | undefined> {
  if (!(await isBig(q, tbl, limit))) return undefined;
  const cs = flat(query.where) ?? refuse();
  const sorts = [query.orderBy ?? []].flat().filter((o: any) => !o.id) as any[];
  const data: Cond[] = cs.filter((c) => !c.id);
  const eq = data.filter(isEq);
  const range = data.filter(isRange);
  const sort = query.by ? format(query.by.keys) : sorts[0] ? sortPath(sorts[0]) : counted && range[0]?.path;
  const unservable =
    (query.by && data.length) ||
    sorts.length > 1 ||
    sorts[0]?.data?.aggregation ||
    eq.length + range.length < data.length ||
    new Set(range.map((c) => c.path)).size > 1 ||
    !cs.every((c) => !c.id || (idServed(c.id) && !data.length && !sort));
  if (unservable) refuse();
  const keyedLast = range[0] || (sort && !eq.some((c) => c.path === sort)); // a sort on an equality is free
  const fields = [...eq.map((c) => c.path), ...(keyedLast ? [range[0]?.path ?? sort] : [])];
  if (!fields.length) return undefined; // the table in id order
  const need: Spec = {
    kind: 'ordered',
    fields: fields.map((p) => keyOf(schema, p)),
  };
  const at = (c: Cond) => need.fields.find((f) => f.path === c.path)!;
  if (range.length && range[0].path !== sort) refuse(`needs index ${entryOf(need)} and a sort on its last field`);
  const sig = (s: Spec) => s.fields.map((f) => `${f.path}:${f.type}`);
  const head = (s: Spec) => JSON.stringify(sig(s).slice(0, eq.length).sort());
  // equalities in any order, then the range or sort key in place
  const serves = (s: Spec) =>
    s.kind === 'ordered' &&
    head(s) === head(need) &&
    sig(need)
      .slice(eq.length)
      .every((p, i) => sig(s)[eq.length + i] === p);
  // every entry that serves it: a ready one, else the first one named with its state
  const found = specs.filter(serves);
  const all = await indexStates(q, tbl, found);
  const st = all.find((x) => x.state === 'ready') ?? all[0];
  if (st?.state !== 'ready')
    refuse(
      `needs index ${entryOf(found[all.indexOf(st!)] ?? need)}: ${!st ? 'not declared' : st.state === 'building' ? `building (job ${st.job})` : st.state}`,
    );
  return join(
    [
      ...eq.map((c) => sql`${raw(keyExpression(at(c)))} = ${image(at(c), c.equals)}`),
      ...range.flatMap((c) =>
        ops(c).map((o) => sql`${raw(keyExpression(at(c)))} ${raw(BOUND[o])} ${image(at(c), c[o])}`),
      ),
      sql`true`,
    ],
    ' and ',
  );
}
