// What differs between two points, as SQL: the revision ranges one side sees and the other does not, and the rows
// written there compared as seen from both sides.
import sql, { empty, type Sql } from 'sql-template-tag';
import { ident, type Point, type Q } from '../../../foundation/db/index.ts';
import type { Change } from '../../../foundation/types/index.ts';
import { CATALOG } from '../constants.ts';
import { CATALOG_SQL, ofTable, visibleAt } from './visibility.ts';

// Two points compared (the diff, the changes of a merge): `from` and `to`.
export type Sides = { from: Point; to: Point };

// Per ancestor branch, the revision range one side sees and the other does not (none seen: from 0); at most one of the
// two is not empty per ancestor.
export const ranges = ({ from, to }: Sides) => sql`
  select l.ancestor, least(coalesce(o.upto, 0), ${from.rev}) as lo, least(l.upto, ${to.rev}) as hi
  from lineage l
  left join lineage o on o.branch = ${from.branch} and o.ancestor = l.ancestor
  where l.branch = ${to.branch}
  union all
  select l.ancestor, least(coalesce(o.upto, 0), ${to.rev}), least(l.upto, ${from.rev})
  from lineage l
  left join lineage o on o.branch = ${to.branch} and o.ancestor = l.ancestor
  where l.branch = ${from.branch}`;

// The uids of the tables a point has.
export const tablesAt = (p: Point) =>
  sql`select v.uid from ver v where ${ofTable(CATALOG, p)} and v.id is not null and ${visibleAt('v', p)}`;

// Rows written in those ranges are the candidates (`c`: tbl, uid, and what else the caller orders by), each compared as seen
// from both sides: uid, table uid, id, data and note at each. A row of a table that neither side has (created and deleted
// in between) is no change. `byTable` (diff, compare): a row counts at a side only while its table is there (`ft`, `tt`: the
// tables each side has).
export const changes = (s: Sides, c: Sql, byTable = false) => {
  const tableThere = (side: string) =>
    byTable ? sql`and (c.tbl = ${CATALOG_SQL} or c.tbl in (select uid from ${ident(side)}))` : empty;
  return sql`
  with ranges as (${ranges(s)}),
  ${byTable ? sql`ft as (${tablesAt(s.from)}), tt as (${tablesAt(s.to)}),` : empty}
  c as (${c}),
  d as (
    select c.*, f.id as from_id, t.id as to_id, f.data as from_data, t.data as to_data, f.note as from_note, t.note as to_note
    from c
    left join lateral (   -- limit 1: a lookup per candidate, not a join
      select tbl, id, data, note from ver v where uid = c.uid and ${visibleAt('v', s.from)} ${tableThere('ft')} limit 1
    ) f on true
    left join lateral (
      select tbl, id, data, note from ver v where uid = c.uid and ${visibleAt('v', s.to)} ${tableThere('tt')} limit 1
    ) t on true
    where (f.id is distinct from t.id or f.data is distinct from t.data or nullif(f.note, 'null') is distinct from nullif(t.note, 'null'))   -- a JSON null note is none
      and (
        c.tbl = ${CATALOG_SQL}
        or exists (
          select from ver w
          where w.uid = c.tbl and w.id is not null and (${visibleAt('w', s.from)} or ${visibleAt('w', s.to)})
        )
      )
  )`;
};

// The rows of the tables in `has` and not in `lacks` (CTEs of `changes`), as point `p` sees them: the diff lists each.
const rowsOfTablesOnly = (has: string, lacks: string, p: Point) => sql`
  select v.tbl, v.uid
  from ver v
  where v.tbl in (select uid from ${ident(has)} except select uid from ${ident(lacks)})
    and v.id is not null and ${visibleAt('v', p)}`;

// The versions written in the ranges (offset 0: one index range scan per range).
const IN_RANGES = sql`ranges r cross join lateral (select tbl, uid from ver where branch = r.ancestor and seq > r.lo and seq <= r.hi offset 0) v`;

const KIND = sql`case when d.from_id is null then 'added' when d.to_id is null then 'removed' else 'changed' end as kind`;

const tableName = (from: Point, to: Point) => sql`
  case when d.tbl = ${CATALOG} then coalesce(d.to_id, d.from_id) else coalesce(
    (select id from ver v where v.uid = d.tbl and ${visibleAt('v', to)}),
    (select id from ver v where v.uid = d.tbl and ${visibleAt('v', from)})
  ) end as tname`;

// Every changed row between the points: all its columns, or as the diff lists them (`listed`): its ids, whether its data
// changed, its kind and its table's name at `to` (at `from` when the table is gone; a catalog row's: its own id); there a
// table one side lacks lists the rows the other side has (added or removed) and none it lacks.
const allChanges = ({ from, to }: Sides, listed: boolean) => sql`
  ${changes(
    { from, to },
    listed
      ? sql`
        select v.tbl, v.uid from ${IN_RANGES}
        union ${rowsOfTablesOnly('ft', 'tt', from)}
        union ${rowsOfTablesOnly('tt', 'ft', to)}`
      : sql`select distinct v.tbl, v.uid from ${IN_RANGES}`,
    listed,
  )}
  select ${listed ? sql`d.tbl, d.from_id, d.to_id, d.from_data is distinct from d.to_data as modified, ${KIND}, ${tableName(from, to)}` : sql`*`}
  from d`;

export type Changed = {
  uid: string;
  tbl: string;
  from_id: string | null;
  to_id: string | null;
  from_data: any;
  to_data: any;
  from_note?: any;
  to_note?: any;
};

export const changedRows = async (q: Q, from: Point, to: Point): Promise<Changed[]> =>
  (await q.query(allChanges({ from, to }, false))).rows;

// Whether anything differs between two points: the diff is net (a row edited and edited back is no change). No distinct:
// a candidate twice is harmless here, and the scan stops at the first that differs.
export const hasChanges = async (q: Q, from: Point, to: Point): Promise<boolean> =>
  (
    await q.query(
      sql`${changes({ from, to }, sql`select v.tbl, v.uid from ${IN_RANGES}`)} select exists (select from d) as x`,
    )
  ).rows[0].x;

// Table names are looked up at `to` (at `from` when the table is gone).
export async function diffRows(q: Q, from: Point, to: Point): Promise<Change[]> {
  const { rows } = await q.query(allChanges({ from, to }, true));
  return rows.map((r): Change => ({
    table: r.tname,
    ...(r.tbl === CATALOG ? {} : { id: r.to_id ?? r.from_id }),
    kind: r.kind,
    ...(r.kind === 'changed' && r.from_id !== r.to_id ? { renamedFrom: r.from_id } : {}),
    modified: r.modified,
  }));
}

export type ChangeCount = { table: string; own: boolean; kind: Change['kind']; n: number };

// The entries of the diff counted by table, kind and whether they are the table's own (catalog) entries.
export const changeCounts = async (q: Q, from: Point, to: Point): Promise<ChangeCount[]> =>
  (
    await q.query(sql`
      select c.tname as "table", c.tbl = ${CATALOG} as own, c.kind, count(*)::int as n
      from (${allChanges({ from, to }, true)}) c
      group by 1, 2, 3
    `)
  ).rows;
