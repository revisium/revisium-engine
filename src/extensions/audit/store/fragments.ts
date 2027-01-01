import sql, { type Sql } from 'sql-template-tag';
import { CATALOG } from '../../plugins/authoring.ts';

export type By = { id: string } | 'unknown' | 'system' | 'erased';

export const byOf = (actor: Sql) => sql`
  case when ${actor} is null then '"unknown"'::jsonb else (
    select case when a.ext is null then '"erased"' when a.ext = '' then '"system"' else jsonb_build_object('id', a.ext) end
    from audit_actor a where a.n = ${actor}
  ) end`;

export const isoOf = (at: Sql) => sql`to_char(${at} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

// The latest name of the table with uid `tbl`.
export const nameOf = (tbl: Sql) =>
  sql`(select v.id from ver v where v.uid = ${tbl} and v.tbl = ${CATALOG} and v.id is not null order by v.seq desc limit 1)`;
