import sql from 'sql-template-tag';
import type { Query } from '../../../foundation/types/index.ts';
import type { Q } from '../../../foundation/db/index.ts';
import { whereSql } from './library.ts';

// A query's `where` over values that are not rows (`find`: a definition's values), each as `data`: which it takes.
export async function matching(q: Q, values: unknown[], where: Query['where']): Promise<boolean[]> {
  const { rows } = await q.query(sql`
    select v.n from (
      select x.data, x.n::int - 1 as n, ''::text as id
      from jsonb_array_elements(${JSON.stringify(values)}::jsonb) with ordinality x(data, n)
    ) v
    where ${whereSql(where)}
  `);
  const taken = new Set(rows.map((r) => r.n));

  return values.map((_, i) => taken.has(i));
}
