// The store's shared SQL fragments, each named once with what it means. Statements are `sql` templates: every value is a
// parameter. `raw` text comes only from code: an identifier or keyword (`ident`, `keyword`) or a named code constant
// whose text the indexes repeat (`FOREVER_SQL`, `CATALOG_SQL`).
import sql, { raw, type Sql } from 'sql-template-tag';

export const FOREVER = '9223372036854775807';
export const CATALOG = '00000000-0000-0000-0000-000000000000'; // the table whose rows are tables

// An identifier or keyword chosen by code (a table alias, a column, a sort direction, a comparison): never a value.
export const ident = (name: string) => raw(name);
export const keyword = (word: string) => raw(word);
// A number from code (a lock class, a chunk size) as literal text, as the statement always had it.
export const constant = (n: number) => raw(String(n));
// Constants as literals: the index expressions (`coalesce(ended, …)`, store/indexes.ts) and the catalog's partial index
// (schema.sql `ver_catalog`, on `tbl::text`) match only their literal text.
export const FOREVER_SQL = raw(FOREVER);
export const CATALOG_SQL = raw(`'${CATALOG}'`);

// The Head of branch `branch` (a value or a column).
export const headOf = (branch: unknown) => sql`(select head from branch where id = ${branch})`;
// Versions `v` written up to the Draft of their branch: committed or in a Draft, not in a job's generation above it.
export const UP_TO_DRAFT = sql`v.seq <= (select draft from branch b where b.id = v.branch)`;
// A revision id as a revision number (an id that is not one: -1, no revision).
export const revNumber = (rev: string) => sql`${/^\d+$/.test(rev) ? rev : -1}::bigint`;
// Versions `v` of rows `uids`, found through the primary key whatever the statistics say.
export const uidAmong = (v: string, uids: string[]) =>
  sql`${ident(v)}.uid = any(array(select unnest(${uids}::uuid[])))`;

// A reader: a branch and a revision, each a value (a parameter) or a column (an `sql` piece, as `b.id`).
export type Reader = { branch: unknown; rev: unknown };

// Version `v` may be visible to the reader only if its branch wrote no newer version of it within the reader's cut (the
// lowest cut of the lineage: sound for every ancestor). An index-usable range in front of the exact, ~12 µs visible() probe.
export const liveAt = (v: string, r: Reader) =>
  sql`coalesce(${ident(v)}.ended, ${FOREVER_SQL}) > (select min(least(l.upto, ${r.rev})) from lineage l where l.branch = ${r.branch})`;
// Version `v` is the one the reader sees of its row (the one visibility rule: schema.sql `visible`).
export const visibleAt = (v: string, r: Reader) =>
  sql`${liveAt(v, r)} and visible(${ident(v)}.uid, ${ident(v)}.seq, ${r.branch}, ${r.rev})`;
// The lineage cut: a version (or point) written on `branch` at `seq` lies within the reader's cut of that ancestor (the
// lineage row `l`).
export const inCut = (branch: unknown, seq: unknown, r: Reader) =>
  sql`l.ancestor = ${branch} and l.branch = ${r.branch} and ${seq} <= least(l.upto, ${r.rev})`;
// Versions `v` written within the reader's lineage: each branch of it up to its cut.
export const lineageJoin = (v: string, r: Reader) =>
  sql`join lineage l on ${inCut(sql`${ident(v)}.branch`, sql`${ident(v)}.seq`, r)}`;

// A row's version: the revision that wrote it (the Draft a job's generation continues: schema.sql `continued`) and its
// identity, id and content (a Draft overwrites in place, so the revision alone would not change between two writes in
// one Draft); with its two time columns.
export const WRITTEN = sql`coalesce((select c.draft from continued c where c.seq = v.seq), v.seq)`;
// Versions written at `seq` keep the tokens of Draft `base` (a job's generation, a partial commit's revision).
export const continues = (seq: unknown, branch: number, base: unknown) => sql`
  insert into continued (seq, branch, draft) values (${seq}, ${branch}, coalesce((select draft from continued where seq = ${base}), ${base}))`;
export const VERSION = sql`${WRITTEN} || '.' || left(md5(concat(v.uid, '/', v.id, '/', v.data)), 12) as version, v.created, v.updated`;
// The time a transaction writes (all its rows share it), as `created` / `updated` hold it.
export const NOW = sql`to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
// `updated` of a new version of row `uid` on branch `branch`: Head's when its id and data equal Head's (an edit back),
// else `or`.
export const keptUpdated = (uid: unknown, id: unknown, data: unknown, branch: unknown, or: Sql) => sql`coalesce(
    (
      select h.updated
      from ver h
      where h.uid = ${uid} and h.id = ${id} and h.data = ${data}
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
