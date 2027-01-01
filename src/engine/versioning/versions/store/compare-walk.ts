// The compare walk (operations/changes): the changes between two points in pages, candidate by candidate in the order
// of an index.
import sql, { join } from 'sql-template-tag';
import { ident, keyword, type Point, type Q } from '../../../foundation/db/index.ts';
import { changes, ranges, tablesAt, type Changed, type Sides } from './changes.ts';
import { visibleAt } from './visibility.ts';

// The ranges that are not empty, by ancestor.
export type Range = { ancestor: number; lo: string; hi: string };

export const changeRanges = async (q: Q, from: Point, to: Point): Promise<Range[]> =>
  (
    await q.query(sql`
      with ranges as (${ranges({ from, to })})
      select ancestor, lo::text, hi::text
      from ranges
      where lo < hi
      order by ancestor
    `)
  ).rows;

// The tables one side lacks, by uid, each with the side that has it: their rows are the walk's last pass, not range
// candidates (diff lists them as that side sees them).
export type OneSided = { tbl: string; branch: number; rev: string };

export const oneSided = async (q: Q, from: Point, to: Point): Promise<OneSided[]> =>
  (
    await q.query(sql`
      with ft as (${tablesAt(from)}), tt as (${tablesAt(to)})
      select uid as tbl, ${from.branch}::int as branch, ${from.rev}::text as rev
      from (select uid from ft except select uid from tt) x
      union all
      select uid, ${to.branch}::int, ${to.rev}::text
      from (select uid from tt except select uid from ft) y
      order by tbl
    `)
  ).rows;

// A batch of the walk: the next `n` after `after`, in tables `tbls` (null: all).
export type Batch = { after: string[]; tbls: string[] | null; n: number };

export type Candidate = { seq: string; tbl: string; id: string | null; uid: string; newest: boolean };

// The next rows of the one-sided tables after `after` (tbl, id), as the side that has each sees them, in (tbl, id) order.
export const oneSidedRows = async (q: Q, tables: OneSided[], b: Batch): Promise<Candidate[]> =>
  (
    await q.query(sql`
      select x.*
      from unnest(${tables.map((t) => t.tbl)}::uuid[], ${tables.map((t) => t.branch)}::int[], ${tables.map((t) => t.rev)}::bigint[])
        s(tbl, branch, rev)
      cross join lateral (
        select v.seq::text, v.tbl, v.id, v.uid, true as newest
        from ver v
        where v.tbl = s.tbl and v.id is not null and (v.tbl, v.id) > (${b.after[0]}::uuid, ${b.after[1]})
          and ${visibleAt('v', { branch: sql`s.branch`, rev: sql`s.rev` })}
        order by v.id
        limit ${b.n}
      ) x
      where s.tbl >= ${b.after[0]}::uuid and s.tbl = any(coalesce(${b.tbls}::uuid[], array[s.tbl]))
      order by x.tbl, x.id
      limit ${b.n}
    `)
  ).rows;

// The next versions written in range `r`, in none of the tables in `skip`, in the order of an index: pass 0 rows by
// (seq, tbl, id), pass 1 removals by (seq, uid). `newest`: no later version of its row lies in any range (each row once).
export const candidates = async (
  q: Q,
  s: Sides,
  r: Range,
  b: Batch & { pass: number; skip: string[] },
): Promise<Candidate[]> => {
  const key = ident(b.pass ? 'v.uid' : 'v.tbl, v.id');
  return (
    await q.query(sql`
      with ranges as (${ranges(s)})
      select v.seq::text, v.tbl, v.id, v.uid,
        not exists (
          select from ranges x
          join ver w on w.uid = v.uid and w.branch = x.ancestor and w.seq > greatest(x.lo, v.seq) and w.seq <= x.hi
        ) as newest
      from ver v
      where v.branch = ${r.ancestor} and v.seq > ${r.lo} and v.seq <= ${r.hi}
        and v.id is ${keyword(b.pass ? '' : 'not ')}null and v.tbl = any(coalesce(${b.tbls}::uuid[], array[v.tbl]))
        and v.tbl <> all(${b.skip}::uuid[])
        and (v.seq, ${key}) > (${join(b.after)})
      order by v.seq, ${key}
      limit ${b.n}
    `)
  ).rows;
};

// The changes among listed candidate rows, in the listed order; data as JSON text.
export const changedPage = async (
  q: Q,
  from: Point,
  to: Point,
  listed: { tbl: string; uid: string }[],
): Promise<(Changed & { from_text: string | null; to_text: string | null })[]> => {
  const tbls = listed.map((c) => c.tbl),
    uids = listed.map((c) => c.uid);
  const c = sql`select * from unnest(${tbls}::uuid[], ${uids}::uuid[]) with ordinality x(tbl, uid, o)`;
  return (
    await q.query(sql`
      ${changes({ from, to }, c, true)}
      select d.*, d.from_data::text as from_text, d.to_data::text as to_text
      from d
      order by d.o
    `)
  ).rows;
};
