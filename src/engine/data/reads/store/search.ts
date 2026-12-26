// Revision-wide search: rows of the given tables at a point whose string and number values hold all the words
// (`plainto_tsquery('simple')`: whole words, any case), by table name then id, keyset-paged. A table answers through its
// ready `{ "kind": "search" }` index; tables without one are scanned only while they hold at most `limit` versions
// together, and the matching versions (every branch and revision) are counted up to `limit`: over either is
// `scan_refused`. One statement: a branch per table (its partial index applies), then the reader condition. Plain PostgreSQL: built-in tsvector and GIN.
import { EngineError, type Hit } from '../../../foundation/types/types.ts';
import { SEARCH, nameOf, states, tsv } from '../../indexes/store/indexes.ts';
import sql, { join, raw } from 'sql-template-tag';
import { VERSION, visibleAt } from '../../../versioning/versions/store/fragments.ts';
import type { Point, Q } from '../../../foundation/db/store.ts';

export async function search(
  q: Q,
  p: Point,
  ts: { uid: string; name: string }[],
  text: string,
  after: string[],
  take: number,
  limit: number,
) {
  const ready = new Set(
    (
      await q.query(sql`select tbl::text from idx where name = any(${ts.map((t) => nameOf(t.uid, SEARCH))}) and ready`)
    ).rows.map((r) => r.tbl),
  );
  // Per table without a ready index: its versions, counted up to limit + 1.
  const unindexed = ts
    .filter((t) => !ready.has(t.uid))
    .map(
      (t) => sql`
        select ${t.uid}::text as uid,
          (select count(*) from (select from ver where tbl = ${t.uid} limit ${limit + 1}) x)::int as n`,
    );
  const open = (unindexed.length ? (await q.query(join(unindexed, ' union all '))).rows : []) as {
    uid: string;
    n: number;
  }[];
  if (open.reduce((n, t) => n + t.n, 0) > limit) {
    const named: string[] = []; // the tables holding versions, most first, each with the state of its entry
    for (const t of open.filter((x) => x.n).sort((x, y) => y.n - x.n))
      named.push(
        ((name, [s]) => `${name} (${s.job ? `building (job ${s.job})` : 'declare { "kind": "search" } in x-indexes'})`)(
          ts.find((x) => x.uid === t.uid)!.name,
          await states(q, t.uid, [SEARCH]),
        ),
      );
    throw new EngineError(
      'scan_refused',
      `more than ${limit} versions in tables without a ready search index: ${named.join(', ')}; or name the tables to search`,
    );
  }
  if (!ts.length) return [];
  // The search index's expression (store/indexes.ts `tsv`), literal so that the index matches.
  const document = raw(tsv(SEARCH));
  const matching = ts.map(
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
  if (rows[0].n > limit)
    throw new EngineError('scan_refused', `more than ${limit} versions match: add a word or name the tables to search`);
  return rows.filter((r) => r.id !== null) as Hit[];
}
