// Queries: `where` / `orderBy` of @revisium/prisma-pg-json over `ver.data` (and `id`), AND the
// reader condition of the point; keyset paging after a row id. The library builds Prisma.Sql objects;
// the shim is sql-template-tag, the package Prisma's Sql was taken from: same sql/raw/join/empty, and
// `.text` / `.values` are what pg takes.
import sql, { empty, join, raw, type Sql } from 'sql-template-tag';
import {
  buildKeysetCondition,
  configurePrisma,
  generateOrderByParts,
  generateWhere,
  parseJsonPath,
  type CursorValue,
  type OrderByPart,
} from '@revisium/prisma-pg-json';
import { EngineError, type Query } from '../../../foundation/types/types.ts';
import { key, type Key } from '../../indexes/store/indexes.ts';
import { noRow } from '../../../versioning/versions/store/versions.ts';
import { UP_TO_DRAFT, VERSION, inCut, liveAt, visibleAt } from '../../../versioning/versions/store/fragments.ts';
import { keyword } from '../../../foundation/db/store/fragments.ts';
import type { Point, Q } from '../../../foundation/db/store.ts';
import { plain } from '../../../foundation/kit/data.ts';
import { nodes, typesOf } from '../../../foundation/schema-model/tree.ts';
import { COLUMN, SYS, columnOf } from '../../../foundation/schema-model/stored.ts';

configurePrisma({ sql, raw, join, empty });
// An index key expression (store/indexes.ts `key`): literal JSON paths from the schema, so that the index matches.
const indexKey = (k: Key, v?: string) => raw(key(k, v));
const FIELDS = { id: 'string', data: 'json', created: 'string', updated: 'string' } as const;
// A row's times: fields of a query beside `data` and `id`, each a column of the version (kit/stored.ts COLUMN), and
// the key of that column (store/indexes.ts), its path the name marked `#`.
export const TIMES = ['createdAt', 'updatedAt'];
export const timeKey = (name: string): Key => ({ path: `#${name}`, type: 'text', column: COLUMN[name] });
const asColumn = (k: string) => (TIMES.includes(k) ? COLUMN[k] : k);

// A query's path (text, or a list already) as segments; none for an empty one.
export const pathSegments = (path: string | string[] | undefined): string[] =>
  Array.isArray(path) ? path : path ? parseJsonPath(path) : [];

// The key of a plain path (store/indexes.ts): a number where the schema has one type, number (also nullable, a one-type
// union, a dictionary value), text otherwise. Not plain (an array index, a wildcard): undefined.
export function keyAt(schema: any, path: string | string[]): Key | undefined {
  const keys = path === '' ? [] : parseJsonPath(path);
  if (!keys.length || keys.some((k) => !/^\w+$/.test(k) || /^(\d+|last)$/.test(k))) return undefined;
  for (const k of keys) schema = schema?.properties?.[k] ?? schema?.additionalProperties;
  const types = new Set(typesOf(schema).map((t) => (t === 'integer' ? 'number' : t)));
  const column = columnOf(schema);
  return {
    path: keys.join('.'),
    type: types.size === 1 && types.has('number') ? 'number' : 'text',
    ...(column ? { column } : {}),
  };
}

// A `where` with every condition on a system field as one on its column: an AND clause beside the object's other keys
// (never a renamed key: `id = A and slug = B` keeps both); a row's time by its column's name. Comparisons only; a
// condition on builtin:version, inside a system field or on an object above one (its stored JSON lacks them) is
// unsupported. Query and bulk filter run through it.
export function columned(schema: any, w: any): any {
  if (Array.isArray(w)) return w.map((x) => columned(schema, x));
  if (!plain(w)) return w;
  const out = Object.fromEntries(
      Object.entries(w).map(([k, x]) => [asColumn(k), LOGIC.includes(k) ? columned(schema, x) : x]),
    ),
    { path, ...ops } = w.data ?? {};
  const keys = pathSegments(path),
    at = keys.map((_, i) => keys.slice(0, i + 1).reduce((s, k) => s?.properties?.[k], schema));
  if (
    keys.length &&
    (at.slice(0, -1).some((s) => SYS in (s ?? {})) ||
      (!(SYS in (at.at(-1) ?? {})) && nodes(at.at(-1) ?? {}).some((n) => SYS in n.schema)))
  )
    throw new EngineError('unsupported', `query: ${keys.join('.')} holds or is inside a system field`);
  const column = columnOf(at.at(-1));
  if (!column) return out;
  if (Object.keys(ops).some((o) => !COMPARE.includes(o)))
    throw new EngineError('unsupported', `query: a system field takes ${COMPARE.join(', ')}`);
  delete out.data;
  return { ...out, AND: [...[out.AND ?? []].flat(), { [column]: ops }] };
}
const COMPARE = ['equals', 'not', 'gt', 'gte', 'lt', 'lte'];
// A data sort by a plain path orders by its key, a sort by a row's time by its column's key; other sorts (array paths,
// aggregations) as the library gives them. An aggregation over a value that is no array, or a sort the library cannot
// build (it leaves it out), is unsupported.
type SortPart = { expression: Sql; direction: string };
function sortPart(schema: any, o: any): SortPart[] {
  const time = TIMES.find((t) => t in o);
  if (time) return [{ expression: indexKey(timeKey(time)), direction: directionOf(o[time]).toUpperCase() }];
  const aggregated = !!o.data?.aggregation;
  if (aggregated && !overArray(schema, o.data.path))
    throw new EngineError('unsupported', 'query: an aggregation reads an array');
  const k = o.data && !aggregated ? keyAt(schema, o.data.path) : undefined;
  if (k) return [{ expression: indexKey(k), direction: (o.data.direction ?? 'asc').toUpperCase() }];
  const parts = refused(() => generateOrderByParts({ tableAlias: 'v', orderBy: [o], fieldConfig: FIELDS }));
  const leftOut = parts.length === 0;
  if (leftOut) throw new EngineError('unsupported', `query: the query library cannot sort by ${JSON.stringify(o)}`);
  return parts;
}
// The path up to its first `[*]` (all of it without one) is an array in the schema.
function overArray(schema: any, path: string | string[]) {
  const keys = refused(() => parseJsonPath(path)),
    wildcard = keys.indexOf('*');
  const at = (wildcard < 0 ? keys : keys.slice(0, wildcard)).reduce(
    (s, k) => (/^(-?\d+|last)$/.test(k) ? s?.items : (s?.properties?.[k] ?? s?.additionalProperties)),
    schema,
  );
  return at?.type === 'array';
}

// After the cursor row in (sort values…, id) order, the id in the direction of the last sort: the library's condition
// (nulls last ascending, first descending, as the order by puts them).
const keyset = (parts: SortPart[], [...values]: unknown[], dir: string): Sql => {
  const id = values.pop() as string;
  return buildKeysetCondition(parts as OrderByPart[], values as CursorValue[], id, sql`v.id`, dir as 'ASC' | 'DESC');
};

// After the cursor row (key value, id) of a one-part sort, as index bounds, each part its own statement in page order:
// the non-null keys past it as one row comparison, the null group (last ascending, first descending) by id.
function pastOne(k: Sql, [value, id]: unknown[], direction: string): Sql[] {
  const ascending = direction === 'ASC',
    inNullGroup = value === null;
  const nullsPast = sql`${k} is null and ${ascending ? sql`v.id > ${id}` : sql`v.id < ${id}`}`;
  if (inNullGroup) return ascending ? [nullsPast] : [nullsPast, sql`${k} is not null`];
  const keysPast = ascending ? sql`(${k}, v.id) > (${value}, ${id})` : sql`(${k}, v.id) < (${value}, ${id})`;
  return ascending ? [keysPast, sql`${k} is null`] : [keysPast];
}

const refused = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    throw new EngineError('unsupported', `query: ${(e as Error).message}`);
  }
};
// A caller's query checked before any SQL is built (an API method's input): the library writes field names (the keys
// of `where` and `orderBy`) and a sort's direction into a statement as text, and its path parser throws a plain Error.
// A key other than the query's fields, a direction other than asc or desc, or a path that does not parse is unsupported.
// `fields`: a row's (VALUE_FIELDS: a `find` over values, which have no times).
export const checked = <T extends object>(qy: T, fields = ROW_FIELDS): T =>
  refused(() => {
    const { where, orderBy = [] } = qy as Query;
    filterChecked(where, fields);
    for (const o of [orderBy].flat()) orderChecked(o, fields);
    return qy;
  });
export const VALUE_FIELDS = ['id', 'data'];
const ROW_FIELDS = [...VALUE_FIELDS, ...TIMES],
  LOGIC = ['AND', 'OR', 'NOT'],
  DIRECTIONS = ['asc', 'desc'];
function filterChecked(w: unknown, fields: string[]): void {
  if (Array.isArray(w)) return w.forEach((x) => filterChecked(x, fields));
  if (!plain(w)) return;
  for (const [k, x] of Object.entries(w))
    if (LOGIC.includes(k)) filterChecked(x, fields);
    else fieldChecked(k, x, fields);
}
const directionOf = (x: any) => (plain(x) ? (x.direction ?? 'asc') : x);
function orderChecked(o: object, fields: string[]) {
  for (const [k, x] of Object.entries(o)) {
    fieldChecked(k, x, fields);
    const direction = directionOf(x);
    if (!DIRECTIONS.includes(direction)) throw new Error(`a sort direction is asc or desc, not ${direction}`);
  }
}
function fieldChecked(k: string, x: unknown, fields: string[]) {
  if (!fields.includes(k)) throw new Error(`no such field: ${k}`);
  const textPath = plain(x) && x.path && !Array.isArray(x.path);
  if (textPath) parseJsonPath(x.path);
}

// A query's `where` as SQL over `v` (also a bulk change's filter).
export const whereSql = (where: object = {}): Sql =>
  refused(() => generateWhere({ where, fieldConfig: FIELDS, tableAlias: 'v' }));

export const run = async (q: Q, s: Sql, rowMode?: 'array'): Promise<any[]> =>
  (await q.query({ text: s.text, values: s.values, rowMode } as any)).rows;

// Rows of table `tbl` seen at `p` that match `where`, ordered by `orderBy` then id, after the row `after`; `by`: see below.
export type By = { tbl: string; keys: string[]; direction: string };
// `count`: the number of the matching rows instead (`upTo`: counted no further than upTo + 1).
export type Count = { upTo?: number };
export async function queryRows(
  q: Q,
  p: Point,
  tbl: string,
  schema: object,
  { where: authored = {}, orderBy = [], take = 100, after, by }: Query & { by?: By },
  implied = sql`true`,
  count?: Count,
): Promise<any> {
  const where = columned(schema, authored),
    reader = visibleAt('v', p);
  if (by) return byTarget(q, p, tbl, whereSql(where), by, take, after);
  const parts = [orderBy].flat().flatMap((o) => sortPart(schema, o)),
    cond = sql`${whereSql(where)} and ${implied}`;
  if (count) return countRows(q, p, sql`v.tbl = ${tbl} and v.id is not null and ${cond}`, count.upTo);
  const dir = parts.at(-1)?.direction ?? 'ASC'; // ids follow the last sort: one index scan direction
  const order = join([...parts.map((x) => sql`${x.expression} ${keyword(x.direction)}`), sql`v.id ${keyword(dir)}`]);
  const page = async (past: Sql, n: number) =>
    run(
      q,
      sql`
        select v.id, v.data, ${VERSION} from ver v
        where v.tbl = ${tbl} and v.id is not null and ${cond} and ${past} and ${reader}
        order by ${order} limit ${n}
      `,
    );
  if (after === undefined) return page(sql`true`, take);
  const [last] = await run(
    q,
    sql`select ${join([...parts.map((x) => x.expression), sql`v.id`])} from ver v where v.tbl = ${tbl} and v.id = ${after} and ${reader}`,
    'array',
  );
  if (!last) throw noRow(after);
  const oneSortPart = parts.length === 1;
  const pasts = oneSortPart ? pastOne(parts[0].expression, last, dir) : [keyset(parts, last, dir)];
  const out: any[] = [];
  for (const past of pasts) if (out.length < take) out.push(...(await page(past, take - out.length)));
  return out;
}

// The number of rows matching `cond` seen at `p`, the visibility rule written into the statement (no function call per
// version: a count walks every match); `upTo`: no further than upTo + 1 rows.
async function countRows(q: Q, p: Point, cond: Sql, upTo?: number): Promise<number> {
  const bounded = upTo === undefined ? empty : sql`limit ${upTo + 1}`;
  if (upTo !== undefined) await walkIndexOrder(q); // bounded: walk an index and stop (a bitmap collects every match first)
  // v is the newest version of its row within the reader's lineage.
  const newest = sql`v.seq = (select max(n.seq) from ver n join lineage l on ${inCut(sql`n.branch`, sql`n.seq`, p)} where n.uid = v.uid)`;
  const [{ count }] = await run(
    q,
    sql`
      select count(*)
      from (select from ver v where ${cond} and ${liveAt('v', p)} and ${newest} ${bounded}) x
    `,
  );
  return Number(count);
}

// Sorted by the id (at `p`) of the row of table `by.tbl` the reference at `by.keys` holds, driven from the target: its
// rows in id order, each one's referrers in id order through the value index, so a page costs its rows, not the table;
// rows with a null reference last ascending, first descending. The cursor is (target id, row id) of the `after` row.
async function byTarget(q: Q, p: Point, tbl: string, cond: Sql, by: By, take: number, after?: string) {
  const asc = by.direction !== 'desc',
    [op, dir] = asc ? [keyword('>'), keyword('ASC')] : [keyword('<'), keyword('DESC')],
    K = (x: string) => indexKey({ path: by.keys.join('.'), type: 'text' }, `${x}.`),
    seenAs = (x: string) => visibleAt(x, p);
  const [c] =
    after === undefined
      ? []
      : await run(
          q,
          sql`
            select t.id as tid, v.id
            from ver v
            left join lateral (
              select w.id from ver w where w.uid = (v.data #>> ${`{${by.keys}}`})::uuid and ${seenAs('w')} limit 1
            ) t on true
            where v.tbl = ${tbl} and v.id = ${after} and ${seenAs('v')}
          `,
        );
  if (after !== undefined && !c) throw noRow(after);
  const inNulls = c?.tid === null,
    past = c && !inNulls,
    out: unknown[] = [];
  // The rows with a null reference, in the sort index's order.
  const nulls = (n: number) =>
    run(
      q,
      sql`
        select v.id, v.data, ${VERSION} from ver v
        where v.tbl = ${tbl} and v.id is not null and ${K('v')} is null and ${cond} and ${seenAs('v')}
          ${inNulls ? sql`and v.id ${op} ${c.id}` : empty}
        order by ${K('v')} ${dir}, v.id ${dir} limit ${n}
      `,
    );
  // Targets in id order (a target nothing refers to costs one probe, before its visibility), referrers of each in id
  // order; the nested loop keeps that order, so the limit stops at the page.
  const linked = (n: number) =>
    run(
      q,
      sql`
        select r.*
        from (
          select *
          from (
            select w.uid, w.id, w.seq, w.ended from ver w
            where w.tbl = ${by.tbl} and exists (select from ver x where x.tbl = ${tbl} and ${K('x')} = w.uid::text)
              ${past ? sql`and w.id ${op}= ${c.tid}` : empty}
            order by w.id ${dir} offset 0
          ) w
          where ${seenAs('w')}
        ) t
        cross join lateral (
          select v.id, v.data, ${VERSION} from ver v
          where v.tbl = ${tbl} and ${K('v')} = t.uid::text and ${cond} and ${seenAs('v')}
            ${past ? sql`and (t.id ${op} ${c.tid} or v.id ${op} ${c.id})` : empty}
          order by v.id ${dir} limit ${n}
        ) r
        limit ${n}
      `,
    );
  for (const phase of asc ? [linked, nulls] : [nulls, linked]) {
    const skip = phase === linked ? inNulls && asc : past && !asc; // the cursor is past this part
    if (out.length < take && !skip) out.push(...(await phase(take - out.length)));
  }
  return out;
}

// Admission (../admission.ts): the versions of table `tbl` up to the Drafts of their branches, counted up to `n`.
export const versionsUpTo = async (q: Q, tbl: string, n: number): Promise<number> =>
  (
    await q.query(
      sql`
        select count(*)::int as n
        from (select from ver v where tbl = ${tbl} and ${UP_TO_DRAFT} limit ${n}) x
      `,
    )
  ).rows[0].n;
// A served query walks the index in its order, never fetches all matches to sort them.
export const walkIndexOrder = (q: Q) => q.query(sql`set local enable_bitmapscan = off`);

// A query's `where` over values that are not rows (`find`: a definition's values), each as `data`: which it takes.
export async function matching(q: Q, values: unknown[], where: Query['where']): Promise<boolean[]> {
  const { rows } = await q.query(sql`
    select v.n from (
      select x.data, x.n::int - 1 as n, ''::text as id
      from jsonb_array_elements(${JSON.stringify(values)}::jsonb) with ordinality x(data, n)
    ) v
    where ${whereSql(where)}
  `);
  const taken = new Set(rows.map((r) => r.n));
  return values.map((_, i) => taken.has(i));
}
