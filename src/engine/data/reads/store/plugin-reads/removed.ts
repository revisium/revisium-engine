import sql, { join, type Sql } from 'sql-template-tag';
import { ident, type Point, type Q } from '../../../../foundation/db/index.ts';
import type { Holder, Reads, Ref, Removed, RemovedReferrers } from '../../../../runtime/plugin-host/index.ts';
import { lineageJoin } from '../../../../versioning/versions/index.ts';
import { run } from '../run.ts';
import { holds } from './holds.ts';

type Pair = [number, string];
type Held = [number, string, string];

// The referrers of removed rows in one statement, joined against them: no list of removed uids leaves the database,
// and the rows to repair only when nothing refuses.
export const removedReads = (q: Q, p: Point, at: Sql): Pick<Reads, 'removedReferrers' | 'removedAmong'> => ({
  removedAmong: async (gone: Sql, uids: string[]): Promise<string[]> =>
    (await run(q, sql`select g.uid::text as uid from (${gone}) g where g.uid = any(${uids}::uuid[])`)).map(
      (r) => r.uid,
    ),
  removedReferrers: async (gone: Sql, of: Removed): Promise<RemovedReferrers> => {
    const [r] = await run(q, removedStatement(p, at, gone, of));
    const restricting = tablesOf(of.restricting);
    const repairing = tablesOf(of.repairing);
    return {
      rows: Number(r.rows),
      subjects: (r.subjects as Pair[]).map(([t, id]) => ({ table: restricting[t], id })),
      first: r.first,
      holders: ((r.holders ?? []) as Held[]).map(([t, id, uid]): Holder => ({ table: repairing[t], id, uid })),
    };
  },
});

const tablesOf = (refs: Ref[]) => [...new Set(refs.map((f) => f.table))];

function removedStatement(p: Point, at: Sql, gone: Sql, of: Removed) {
  const page = of.cap + 1;
  return sql`
    with gone as (${gone}),
    held as (${heldBy(of.repairing, at)}),
    counted as (
      select count(*) as n from (select uid from held union select unnest(${of.repaired}::uuid[])) c
    ),
    restricted as (${restrictedBy(p, of.restricting, at, page)}),
    subjects as (${subjectsOf(of.restricting, at, page)}),
    refused as (select exists (select from subjects) or (select n from counted) > ${of.cap} as yes)
    select (select n from counted) as rows,
      (select coalesce(jsonb_agg(jsonb_build_array(t, id) order by ord), '[]') from subjects) as subjects,
      case when (select yes from refused) then (select n.id from gone g ${lastId(p, 'g')} order by n.id limit 1) end
        as first,
      case when not (select yes from refused) then (${holdersOf(p)}) end as holders
  `;
}

// Each removed row's holders (`t`: the table's place in `refs`), one index probe per removed uid and field.
function heldBy(refs: Ref[], at: Sql) {
  if (!refs.length) {
    return sql`select null::int as t, null::text as id, null::uuid as uid, null::uuid as target where false`;
  }
  const tables = tablesOf(refs);
  const parts = refs.map(
    (f) =>
      sql`select ${tables.indexOf(f.table)}::int as t, v.id, v.uid, g.uid as target from gone g join ver v on ${holds(f.uid, f.path, sql`g.uid::text`)} and ${at}`,
  );

  return join(parts, ' union all ');
}

// The rows to repair (at most the cap); tables in the order a removal in the call meets them (by the first removed row
// each holds, by id, then their place in `refs`), rows by id.
const holdersOf = (p: Point) => sql`
  select jsonb_agg(jsonb_build_array(h.t, h.id, h.uid) order by o.first, h.t, h.id)
  from (select distinct t, id, uid from held) h
  join (select x.t, min(n.id) as first from held x ${lastId(p, 'x', 'target')} group by x.t) o using (t)
`;

// The first `page` removed rows by id a restrict reference holds.
function restrictedBy(p: Point, refs: Ref[], at: Sql, page: number) {
  const held = refs.map(
    (f) => sql`exists (select from ver v where ${holds(f.uid, f.path, sql`g.uid::text`)} and ${at})`,
  );
  const any = held.length ? join(held, ' or ') : sql`false`;

  return sql`select g.uid, n.id as gid from gone g ${lastId(p, 'g')} where ${any} order by n.id limit ${page}`;
}

// Their referrers as a removal in the call reads them: per removed row in id order, the first `page` by table (in the
// order of `refs`), id and path; each row once, the first `page` in all.
function subjectsOf(refs: Ref[], at: Sql, page: number) {
  if (!refs.length) {
    return sql`select null::int as t, null::text as id, null::bigint as ord where false`;
  }
  const tables = tablesOf(refs);
  const parts = refs.map(
    (f) =>
      sql`select ${tables.indexOf(f.table)}::int as t, v.id, ${f.path}::text as path from ver v where ${holds(f.uid, f.path, sql`r.uid::text`)} and ${at}`,
  );

  return sql`
    select t, id, min(ord) as ord from (
      select s.t, s.id, row_number() over (order by r.gid, s.t, s.id, s.path collate "C") as ord
      from restricted r cross join lateral (
        select * from (${join(parts, ' union all ')}) u order by t, id, path collate "C" limit ${page}
      ) s
    ) x
    group by t, id order by min(ord) limit ${page}
  `;
}

// The id the removed row `alias`.`column` held last within the reader's lineage, as `n.id`.
const lastId = (p: Point, alias: string, column = 'uid') => sql`
  cross join lateral (
    select v.id from ver v ${lineageJoin('v', p)}
    where v.uid = ${ident(alias)}.${ident(column)} and v.id is not null order by v.seq desc limit 1
  ) n`;
