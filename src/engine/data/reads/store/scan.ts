import sql from 'sql-template-tag';
import type { Q } from '../../../foundation/db/index.ts';
import { UP_TO_DRAFT } from '../../../versioning/versions/index.ts';

// The versions of table `tbl` up to the Drafts of their branches, counted up to `n`.
export const versionsUpTo = async (q: Q, tbl: string, n: number): Promise<number> =>
  (
    await q.query(
      sql`
        select count(*)::int as n
        from (select from ver v where tbl = ${tbl} and ${UP_TO_DRAFT} limit ${n}) x
      `,
    )
  ).rows[0].n;

// A served query walks the index in its order, never fetches all matches to sort them.
export const walkIndexOrder = (q: Q) => q.query(sql`set local enable_bitmapscan = off`);
