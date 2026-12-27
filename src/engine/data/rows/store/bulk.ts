import sql from 'sql-template-tag';
import { whereSql } from '../../reads/store/query.ts';

// The rows a bulk job changes: of table `tbl`, the resolved `uids` or those `where` takes.
export const bulkMatch = (tbl: string, uids: string[] | undefined, where: any) =>
  sql`(v.tbl = ${tbl}::uuid and (${uids ? sql`v.uid = any(${uids}::uuid[])` : whereSql(where)}))`;
