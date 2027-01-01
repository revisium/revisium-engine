import sql from 'sql-template-tag';
import type { Point, Q } from '../../../../foundation/db/index.ts';
import type { Reads } from '../../../../runtime/plugin-host/index.ts';
import { UP_TO_DRAFT } from '../../../../versioning/versions/index.ts';
import { run } from '../run.ts';

export const historyReads = (q: Q, p: Point): Pick<Reads, 'everHeld' | 'writtenMatching'> => ({
  // Not another job's generation: it may be cleaned.
  everHeld: async (tbl: string, ids: string[]): Promise<{ id: string; data: any }[]> =>
    run(
      q,
      sql`
        select id, data from ver v
        where tbl = ${tbl} and id = any(${ids}::text[]) and data is not null
          and (${UP_TO_DRAFT} or seq = ${p.rev})
      `,
    ),
  writtenMatching: async (tbl: string, jsonpaths: string[]): Promise<string[]> =>
    (
      await run(
        q,
        sql`
          select id from ver
          where branch = ${p.branch} and seq = ${p.rev} and tbl = ${tbl} and id is not null
            and exists (select from unnest(${jsonpaths}::text[]) p where jsonb_path_exists(data, p::jsonpath))
          order by id
        `,
      )
    ).map((r) => r.id),
});
