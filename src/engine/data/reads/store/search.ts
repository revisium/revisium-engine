import sql, { join, raw } from 'sql-template-tag';
import type { Hit } from '../../../foundation/types/index.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';
import { VERSION, visibleAt } from '../../../versioning/versions/index.ts';
import { SEARCH, searchExpressionOf } from '../../indexes/index.ts';

// A search at a point: its tables, its words, its page after the cursor (table, id), and the cap on matches.
export type Search = {
  tables: { uid: string; name: string }[];
  text: string;
  after: string[];
  take: number;
  limit: number;
};

// Per table: its versions, counted up to limit + 1.
export async function versionsOfTables(q: Q, uids: string[], limit: number): Promise<{ uid: string; n: number }[]> {
  const counted = uids.map(
    (uid) => sql`
        select ${uid}::text as uid,
          (select count(*) from (select from ver where tbl = ${uid} limit ${limit + 1}) x)::int as n`,
  );
  if (!counted.length) {
    return [];
  }

  return (await q.query(join(counted, ' union all '))).rows;
}

// One statement: a branch per table (its partial index applies), then the reader condition; `n`: the matching versions
// of every branch and revision, counted up to limit + 1.
export async function matchingVersions(q: Q, p: Point, { tables, text, after, take, limit }: Search) {
  // The search entry's expression, literal so that its index matches.
  const document = raw(searchExpressionOf(SEARCH));
  const matching = tables.map(
    (t) => sql`
      select ${t.name}::text as t, uid, seq, branch, ended, id, data, note, created, updated from ver
      where tbl = ${t.uid} and ${document} @@ plainto_tsquery('simple', ${text})`,
  );
  const { rows } = await q.query(sql`
    with m as (select * from (${join(matching, ' union all ')}) x limit ${limit}::int + 1)
    select (select count(*) from m)::int as n, v.t as table, v.id, v.data, v.note, ${VERSION}
    from (select) one
    left join lateral (
      select * from m v where ${visibleAt('v', p)} and (v.t, v.id) > (${join(after)}) order by v.t, v.id limit ${take}
    ) v on true
  `);

  return rows as (Hit & { n: number })[];
}
