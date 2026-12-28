import sql, { join, type Sql } from 'sql-template-tag';
import { keyword, type Point, type Q } from '../../../foundation/db/index.ts';
import { VERSION, noRow, visibleAt } from '../../../versioning/versions/index.ts';
import { columned } from '../query/columns.ts';
import type { Admitted, Queried } from '../query/types.ts';
import { byTarget } from './by-target.ts';
import { pastCursor } from './cursor.ts';
import { fillPage } from './fill.ts';
import { filterSql } from './filter.ts';
import { whereSql, type SortPart } from './library.ts';
import { run } from './run.ts';
import { sortParts } from './sort.ts';

type Sorted = { tbl: string; cond: Sql; parts: SortPart[] };

type Paged = { take: number; after?: string };

// Rows of the table seen at `p` that match `where`, ordered by `orderBy` then id, after the row `after`.
export async function queryRows(q: Q, p: Point, table: Queried, { request, implied }: Admitted) {
  const { where: authored = {}, orderBy = [], take = 100, after, by } = request;
  const where = columned(table.schema, authored);
  if (by) {
    return byTarget(q, p, { tbl: table.uid, cond: whereSql(where) }, { by, take, after });
  }
  const parts = [orderBy].flat().flatMap((o) => sortParts(table.schema, o));
  const sorted = { tbl: table.uid, cond: filterSql(where, implied), parts };

  return sortedRows(q, p, sorted, { take, after });
}

async function sortedRows(q: Q, p: Point, { tbl, cond, parts }: Sorted, { take, after }: Paged) {
  const reader = visibleAt('v', p);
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
  if (after === undefined) {
    return page(sql`true`, take);
  }
  const [last] = await run(
    q,
    sql`select ${join([...parts.map((x) => x.expression), sql`v.id`])} from ver v where v.tbl = ${tbl} and v.id = ${after} and ${reader}`,
    'array',
  );
  if (!last) {
    throw noRow(after);
  }

  return fillPage(
    take,
    pastCursor(parts, last, dir).map((past) => (n: number) => page(past, n)),
  );
}
