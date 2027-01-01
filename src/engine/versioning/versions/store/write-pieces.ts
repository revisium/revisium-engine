// The pieces every write of row versions shares, the bulk writes of other modules included.
import sql, { type Sql } from 'sql-template-tag';
import { headOf } from './visibility.ts';

// The time a transaction writes (all its rows share it), as `created` / `updated` hold it.
export const NOW = sql`to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

// A new version of a row: its uid, id and data (each a value or a column).
export type Written = { uid: unknown; id: unknown; data: unknown };

// `updated` of a new version of row `w` on branch `branch`: Head's when its id and data equal Head's (an edit back),
// else `or`.
export const keptUpdated = (w: Written, branch: unknown, or: Sql) => sql`coalesce(
    (
      select h.updated
      from ver h
      where h.uid = ${w.uid} and h.id = ${w.id} and h.data = ${w.data}
        and visible(h.uid, h.seq, ${branch}, ${headOf(branch)})
    ),
    ${or}
  )`;

// A row version written: its columns, and a second write of it in the same revision replacing it.
export const INSERT_VERSION = sql`insert into ver (tbl, uid, seq, branch, id, data, note, created, updated)`;
export const ON_VERSION_CONFLICT = sql`on conflict (uid, branch, seq) do update set id = excluded.id, data = excluded.data, note = excluded.note`;

// Bulk writes: the version triggers stand aside (schema.sql `mark_dirty`) until `BULK_OFF`.
export const BULK_ON = sql`set local revisium.bulk = 'on'`;
export const BULK_OFF = sql`set local revisium.bulk = 'off'`;
