// A row's version token: the revision that wrote it (the Draft a job's generation continues: tables.sql `continued`) and
// its identity, id and content (a Draft overwrites in place, so the revision alone would not change between two writes
// in one Draft); with its two time columns.
import sql from 'sql-template-tag';

export const WRITTEN = sql`coalesce((select c.draft from continued c where c.seq = v.seq), v.seq)`;

export const VERSION = sql`${WRITTEN} || '.' || left(md5(concat(v.uid, '/', v.id, '/', v.data)), 12) as version, v.created, v.updated`;

// Versions written at `seq` keep the tokens of Draft `base` (a job's generation, a partial commit's revision).
export const continues = (seq: unknown, branch: number, base: unknown) => sql`
  insert into continued (seq, branch, draft) values (${seq}, ${branch}, coalesce((select draft from continued where seq = ${base}), ${base}))`;
