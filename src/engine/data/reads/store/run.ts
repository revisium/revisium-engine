import type { Sql } from 'sql-template-tag';
import type { Q } from '../../../foundation/db/index.ts';

export const run = async (q: Q, s: Sql, rowMode?: 'array'): Promise<any[]> =>
  (await q.query({ text: s.text, values: s.values, rowMode } as any)).rows;
