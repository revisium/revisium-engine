import sql, { type Sql } from 'sql-template-tag';
import { whereSql } from './library.ts';

// `where` with system fields as columns; `implied`: the bounds of the index that serves it.
export const filterSql = (where: object, implied: Sql = sql`true`): Sql => sql`${whereSql(where)} and ${implied}`;
