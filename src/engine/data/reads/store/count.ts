import sql, { empty, type Sql } from 'sql-template-tag';
import type { Point, Q } from '../../../foundation/db/index.ts';
import { inCut, liveAt } from '../../../versioning/versions/index.ts';
import { columned } from '../query/columns.ts';
import type { Admitted, Queried } from '../query/types.ts';
import { whereSql } from './library.ts';
import { run } from './run.ts';
import { walkIndexOrder } from './scan.ts';

export async function countRows(q: Q, p: Point, table: Queried, { query, implied = sql`true` }: Admitted) {
  const { where: authored = {}, count } = query;
  const cond = sql`${whereSql(columned(table.schema, authored))} and ${implied}`;

  return countMatching(q, p, sql`v.tbl = ${table.uid} and v.id is not null and ${cond}`, count?.upTo);
}

// The visibility rule is written into the statement, no function call per version: a count walks every match.
async function countMatching(q: Q, p: Point, cond: Sql, upTo?: number): Promise<number> {
  const bounded = upTo === undefined ? empty : sql`limit ${upTo + 1}`;
  if (upTo !== undefined) {
    await walkIndexOrder(q); // bounded: walk an index and stop (a bitmap collects every match first)
  }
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
