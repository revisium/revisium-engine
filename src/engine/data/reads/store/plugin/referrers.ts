import sql, { empty, join, type Sql } from 'sql-template-tag';
import type { Backlink } from '../../../../foundation/types/types.ts';
import { keyword, type Point, type Q } from '../../../../foundation/db/index.ts';
import { seq } from '../../../../foundation/kit/data.ts';
import { format, segments } from '../../../../foundation/schema-model/tree.ts';
import type { Reads, Ref } from '../../../../runtime/plugin-host/index.ts';
import { liveAt, visibleAt } from '../../../../versioning/versions/index.ts';
import { run } from '../run.ts';
import { holds } from './holds.ts';

export const referrerReads = (q: Q, p: Point): Pick<Reads, 'counts' | 'referrers'> => ({
  counts: (refs: Ref[], id: string, cap?: number) => countsOf(q, p, refs, { id, cap }),
  referrers: (refs: Ref[], id: string, after?: Backlink, limit = 100) => referrersOf(q, p, refs, { id, after, limit }),
});

// A row holding the value twice in an array counts once.
function countsOf(q: Q, p: Point, refs: Ref[], { id, cap }: { id: string; cap?: number }) {
  const at = visibleAt('v', p);
  const bounded = cap === undefined ? empty : sql`limit ${cap}`;
  return seq(refs, async (f) => ({
    table: f.table,
    path: segments(f.path),
    rows: Number(
      (
        await run(
          q,
          sql`
              select count(*)
              from (select from ver v where ${holds(f.uid, f.path, id)} and ${at} ${bounded}) c
            `,
        )
      )[0].count,
    ),
  }));
}

// Per field: candidate versions from its index in id order; live drops versions ended within the reader's cut before
// visible(), which runs only until the page fills.
async function referrersOf(q: Q, p: Point, refs: Ref[], page: { id: string; after?: Backlink; limit: number }) {
  const { id, after, limit } = page;
  const fs = refs.filter((f) => !after || f.table >= after.table),
    tables = [...new Set(fs.map((f) => f.table))];
  if (!fs.length) {
    return [];
  }
  const parts = fs.map((f): Sql => {
    const same = after?.table === f.table,
      from = keyword(same && f.path <= format(after.path) ? '>' : '>=');
    return sql`(
          select ${tables.indexOf(f.table)}::int as t, id, ${f.path}::text as path
          from (
            select v.uid, v.seq, v.id from ver v
            where ${holds(f.uid, f.path, id)} and ${liveAt('v', p)} and v.id ${from} ${same ? after.id : ''}
            order by v.id offset 0
          ) c
          where visible(c.uid, c.seq, ${p.branch}, ${p.rev})
          limit ${limit}
        )`;
  });
  const rows = await run(
    q,
    sql`select * from (${join(parts, ' union all ')}) u order by t, id, path collate "C" limit ${limit}`,
  );
  return rows.map((r): Backlink => ({ table: tables[r.t], id: r.id, path: segments(r.path) }));
}
