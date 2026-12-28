import sql, { join, type Sql } from 'sql-template-tag';
import type { Point, Q } from '../../../../foundation/db/index.ts';
import type { Reads, Ref, Removed, RemovedReferrers } from '../../../../runtime/plugin-host/index.ts';
import { lineageJoin } from '../../../../versioning/versions/index.ts';
import { run } from '../run.ts';
import { holds } from './holds.ts';

type Pair = [number | string, string];

// The referrers of removed rows in one statement, joined against them: no list of removed uids leaves the database.
export const removedReads = (q: Q, p: Point, at: Sql): Pick<Reads, 'removedReferrers'> => ({
  removedReferrers: async (gone: Sql, of: Removed): Promise<RemovedReferrers> => {
    const [r] = await run(q, removedStatement(p, at, gone, of));
    const names = tablesOf(of.restricting);
    return {
      rows: Number(r.rows),
      holders: (r.holders as Pair[]).map(([table, id]) => ({ table: String(table), id })),
      held: r.held,
      subjects: (r.subjects as Pair[]).map(([t, id]) => ({ table: names[Number(t)], id })),
      first: r.first,
    };
  },
});

const tablesOf = (refs: Ref[]) => [...new Set(refs.map((f) => f.table))];

function removedStatement(p: Point, at: Sql, gone: Sql, of: Removed) {
  const page = of.cap + 1;
  return sql`
    with gone as (${gone}),
    held as (${heldBy(of.repairing, at)}),
    holders as (select distinct t, id from held),
    counted as (
      select count(*) as n from (
        select t, id from holders
        union select * from unnest(${of.repaired.map((x) => x.table)}::text[], ${of.repaired.map((x) => x.id)}::text[])
      ) c
    ),
    shown as (select t, id from holders order by t, id limit ${page}),
    restricted as (${restrictedBy(p, of.restricting, at, page)}),
    subjects as (${subjectsOf(of.restricting, at, page)})
    select (select n from counted) as rows,
      (select coalesce(jsonb_agg(jsonb_build_array(t, id) order by t, id), '[]') from shown) as holders,
      (select coalesce(array_agg(distinct h.uid::text), '{}') from held h join shown using (t, id)) as held,
      (select coalesce(jsonb_agg(jsonb_build_array(t, id) order by ord), '[]') from subjects) as subjects,
      case when exists (select from subjects) or (select n from counted) > ${of.cap}
        then (select n.id from gone g ${lastId(p)} order by n.id limit 1) end as first
  `;
}

// Each removed row's holders, one index probe per removed uid and field.
function heldBy(refs: Ref[], at: Sql) {
  if (!refs.length) {
    return sql`select null::text as t, null::text as id, null::uuid as uid where false`;
  }
  const parts = refs.map(
    (f) =>
      sql`select ${f.table}::text as t, v.id, g.uid from gone g join ver v on ${holds(f.uid, f.path, sql`g.uid::text`)} and ${at}`,
  );

  return join(parts, ' union all ');
}

// The first `page` removed rows by id a restrict reference holds.
function restrictedBy(p: Point, refs: Ref[], at: Sql, page: number) {
  const held = refs.map(
    (f) => sql`exists (select from ver v where ${holds(f.uid, f.path, sql`g.uid::text`)} and ${at})`,
  );
  const any = held.length ? join(held, ' or ') : sql`false`;

  return sql`select g.uid, n.id as gid from gone g ${lastId(p)} where ${any} order by n.id limit ${page}`;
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

// The id removed row `g` held last within the reader's lineage, as `n.id`.
const lastId = (p: Point) => sql`
  cross join lateral (
    select v.id from ver v ${lineageJoin('v', p)} where v.uid = g.uid and v.id is not null order by v.seq desc limit 1
  ) n`;
