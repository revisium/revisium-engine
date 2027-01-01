import sql, { join, raw, type Sql } from 'sql-template-tag';
import type { Point, Q } from '../../../../foundation/db/index.ts';
import type { Found, Reads } from '../../../../runtime/plugin-host/index.ts';
import { keyExpression } from '../../../../versioning/field-sql/index.ts';
import { rowsByUid } from '../../../../versioning/versions/index.ts';
import { run } from '../run.ts';
import { holds } from './holds.ts';

// `at`: the point's visibility, built when the store is.
export const rowReads = (q: Q, p: Point, at: Sql): Pick<Reads, 'byId' | 'byUid' | 'byValue' | 'referring'> => ({
  byId: (tbl: string, ids: string[]): Promise<Found[]> =>
    run(
      q,
      sql`select v.uid, v.tbl, v.id, v.data, v.note from ver v where v.tbl = ${tbl} and v.id = any(${ids}::text[]) and ${at} order by v.id`,
    ),
  byUid: async (uids: string[]): Promise<Found[]> => (await rowsByUid(q, p, uids)) as Found[],
  byValue: (tbl: string, paths: string[], values: string[], cap?: number): Promise<Found[]> =>
    run(
      q,
      sql`
        select v.uid, v.tbl, v.id, v.data from ver v
        where (${join(
          paths.map((path) => holds(tbl, path, values, true)),
          ' or ',
        )}) and ${at}
        ${cap ? sql`limit ${cap}` : sql`order by v.id`}
      `,
    ),
  referring: (tbl: string, path: string, values: string[], limit: number): Promise<Found[]> =>
    run(
      q,
      sql`
        select v.*
        from unnest(${values}::text[]) t(x),
        lateral (
          select v.uid, v.tbl, v.id, v.data, v.note, v.created from ver v
          where v.tbl = ${tbl} and ${raw(keyExpression({ path, type: 'text' }))} = t.x and ${at}
          order by v.id limit ${limit}
        ) v
      `,
    ),
});
