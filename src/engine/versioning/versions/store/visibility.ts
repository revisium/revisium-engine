// What a reader sees of row versions, as SQL pieces. Statements are `sql` templates: every value is a parameter. `raw`
// text comes only from code: an identifier (`ident`) or a named code constant whose text the indexes repeat.
import sql, { raw } from 'sql-template-tag';
import { ident, type Point } from '../../../foundation/db/index.ts';
import { CATALOG, FOREVER } from '../constants.ts';

// Constants as literals: the index expressions (`coalesce(ended, …)`, data/indexes) and the catalog's partial index
// (tables.sql `ver_catalog`, on `tbl::text`) match only their literal text.
export const FOREVER_SQL = raw(FOREVER);
export const CATALOG_SQL = raw(`'${CATALOG}'`);

// A reader: a branch and a revision, each a value (a parameter) or a column (an `sql` piece, as `b.id`).
export type Reader = { branch: unknown; rev: unknown };

// The Head of branch `branch` (a value or a column).
export const headOf = (branch: unknown) => sql`(select head from branch where id = ${branch})`;

// Versions `v` written up to the Draft of their branch: committed or in a Draft, not in a job's generation above it.
export const UP_TO_DRAFT = sql`v.seq <= (select draft from branch b where b.id = v.branch)`;

// Versions `v` of rows `uids`, found through the primary key whatever the statistics say.
export const uidAmong = (v: string, uids: string[]) =>
  sql`${ident(v)}.uid = any(array(select unnest(${uids}::uuid[])))`;

// Version `v` may be visible to the reader only if its branch wrote no newer version of it within the reader's cut (the
// lowest cut of the lineage: sound for every ancestor). An index-usable range in front of the exact, ~12 µs visible() probe.
export const liveAt = (v: string, r: Reader) =>
  sql`coalesce(${ident(v)}.ended, ${FOREVER_SQL}) > (select min(least(l.upto, ${r.rev})) from lineage l where l.branch = ${r.branch})`;

// Version `v` is the one the reader sees of its row (the one visibility rule: tables.sql `visible`).
export const visibleAt = (v: string, r: Reader) =>
  sql`${liveAt(v, r)} and visible(${ident(v)}.uid, ${ident(v)}.seq, ${r.branch}, ${r.rev})`;

// The lineage cut: a version (or point) written on `branch` at `seq` lies within the reader's cut of that ancestor (the
// lineage row `l`).
export const inCut = (branch: unknown, seq: unknown, r: Reader) =>
  sql`l.ancestor = ${branch} and l.branch = ${r.branch} and ${seq} <= least(l.upto, ${r.rev})`;

// The reader sees the point written on `branch` at `seq`.
export const pointSeen = (r: Reader, branch: unknown, seq: unknown) =>
  sql`exists (select from lineage l where ${inCut(branch, seq, r)})`;

// Versions `v` written within the reader's lineage: each branch of it up to its cut.
export const lineageJoin = (v: string, r: Reader) =>
  sql`join lineage l on ${inCut(sql`${ident(v)}.branch`, sql`${ident(v)}.seq`, r)}`;

// Catalog rows of every project share one table uid: a catalog read takes the reader's lineage only, through the
// partial index on catalog rows (tables.sql; its text predicate, never `tbl = …`, which (tbl, id, seq) serves over every
// project's catalog whatever the statistics). Any other table reads as always.
export const ofTable = (tbl: string, p: Point) =>
  tbl === CATALOG
    ? sql`v.tbl::text = ${CATALOG_SQL} and v.branch = any(array(select ancestor from lineage where branch = ${p.branch}))`
    : sql`v.tbl = ${tbl}`;
