import sql from 'sql-template-tag';
import type { Point, Q } from '../../../../foundation/db/index.ts';
import type { Reads } from '../../../../runtime/plugin-host/index.ts';
import { UP_TO_DRAFT } from '../../../../versioning/versions/index.ts';
import { run } from '../run.ts';

export const historyReads = (q: Q, p: Point): Pick<Reads, 'everHeld'> => ({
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
});
