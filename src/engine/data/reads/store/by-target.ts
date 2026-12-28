import sql, { empty, type Sql } from 'sql-template-tag';
import { keyword, type Point, type Q } from '../../../foundation/db/index.ts';
import { VERSION, noRow, visibleAt } from '../../../versioning/versions/index.ts';
import type { By } from '../query/types.ts';
import { fillPage, type Read } from './fill.ts';
import { run } from './run.ts';
import { indexKey } from './sort.ts';

type Matched = { tbl: string; cond: Sql };

type Walk = Matched & { p: Point; by: By };

// The cursor: (target id, row id) of the `after` row; `tid` null: in the null group.
type Cursor = { tid: string | null; id: string };

const orderOf = (by: By) =>
  by.direction !== 'desc' ? { op: keyword('>'), dir: keyword('ASC') } : { op: keyword('<'), dir: keyword('DESC') };

const K = (by: By, x: string) => indexKey({ path: by.keys.join('.'), type: 'text' }, `${x}.`);

// Driven from the target: its rows in id order, each one's referrers in id order through the value index, so a page
// costs its rows, not the table. Rows with a null reference come last ascending, first descending.
export async function byTarget(q: Q, p: Point, matched: Matched, page: { by: By; take: number; after?: string }) {
  const walk: Walk = { ...matched, p, by: page.by };
  const c = page.after === undefined ? undefined : await cursorOf(q, walk, page.after);
  const inNulls = c?.tid === null;
  const past = !!c && !inNulls;
  const linked: Read<unknown> = (n) => run(q, linkedRows(walk, past ? c : undefined, n));
  const nulls: Read<unknown> = (n) => run(q, nullRows(walk, inNulls ? c : undefined, n));
  if (page.by.direction !== 'desc') {
    return fillPage(page.take, inNulls ? [nulls] : [linked, nulls]);
  }

  return fillPage(page.take, past ? [linked] : [nulls, linked]);
}

async function cursorOf(q: Q, { tbl, p, by }: Walk, after: string): Promise<Cursor> {
  const seenAs = (x: string) => visibleAt(x, p);
  const [c] = await run(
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
  if (!c) {
    throw noRow(after);
  }

  return c;
}

// The rows with a null reference, in the sort index's order; `c`: the cursor in this group.
function nullRows({ tbl, cond, p, by }: Walk, c: Cursor | undefined, n: number): Sql {
  const { op, dir } = orderOf(by);
  const seenAs = (x: string) => visibleAt(x, p);

  return sql`
        select v.id, v.data, ${VERSION} from ver v
        where v.tbl = ${tbl} and v.id is not null and ${K(by, 'v')} is null and ${cond} and ${seenAs('v')}
          ${c ? sql`and v.id ${op} ${c.id}` : empty}
        order by ${K(by, 'v')} ${dir}, v.id ${dir} limit ${n}
      `;
}

// Targets in id order (a target nothing refers to costs one probe, before its visibility), referrers of each in id
// order; the nested loop keeps that order, so the limit stops at the page. `c`: the cursor past the null group.
function linkedRows({ tbl, cond, p, by }: Walk, c: Cursor | undefined, n: number): Sql {
  const { op, dir } = orderOf(by);
  const seenAs = (x: string) => visibleAt(x, p);

  return sql`
        select r.*
        from (
          select *
          from (
            select w.uid, w.id, w.seq, w.ended from ver w
            where w.tbl = ${by.tbl} and exists (select from ver x where x.tbl = ${tbl} and ${K(by, 'x')} = w.uid::text)
              ${c ? sql`and w.id ${op}= ${c.tid}` : empty}
            order by w.id ${dir} offset 0
          ) w
          where ${seenAs('w')}
        ) t
        cross join lateral (
          select v.id, v.data, ${VERSION} from ver v
          where v.tbl = ${tbl} and ${K(by, 'v')} = t.uid::text and ${cond} and ${seenAs('v')}
            ${c ? sql`and (t.id ${op} ${c.tid} or v.id ${op} ${c.id})` : empty}
          order by v.id ${dir} limit ${n}
        ) r
        limit ${n}
      `;
}
