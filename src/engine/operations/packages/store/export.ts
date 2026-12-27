import sql from 'sql-template-tag';
import type { Point, Q } from '../../../foundation/db/index.ts';

// Export: the branch name and the time of a committed revision; none when `p.rev` is not one.
export const committed = async (q: Q, p: Point): Promise<{ name: string; at: string } | undefined> =>
  (
    await q.query(sql`
      select b.name, r.at
      from rev r
      join branch b on b.id = r.branch
      where r.seq = ${p.rev}
    `)
  ).rows[0];
