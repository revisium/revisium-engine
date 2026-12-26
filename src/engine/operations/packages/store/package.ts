// The SQL of export and import (../export.ts, ../import.ts). An import's rows are written raw at its
// generation G, of table `tbl`, against the base D the Draft is read at.
import sql from 'sql-template-tag';
import { CATALOG_SQL, NOW, BULK_ON, visibleAt, lineageJoin } from '../../../versioning/versions/store/fragments.ts';
import { constant, keyword } from '../../../foundation/db/store/fragments.ts';
import type { Point, Q } from '../../../foundation/db/store.ts';
import type { Job } from '../../../runtime/jobs/jobs.ts';
import { noted } from '../../../versioning/calls/store/requests.ts';

const CHUNK = 2000; // rows per `encode` step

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

// Of these uids, those a version in the lineage of `branch` ever held.
export const everInLineage = async (q: Q, uids: string[], branch: number): Promise<string[]> =>
  (
    await q.query(sql`
      select uid from ver
      where uid = any(${uids}::uuid[]) and branch in (select ancestor from lineage where branch = ${branch})
    `)
  ).rows.map((r) => r.uid);

// One piece inserted raw at G (bulk: the step writes no other row). `exact`: both dates as read; else the row's own
// `created` when it has one, and the time of the apply as `updated`.
export async function loadPiece(q: Q, job: Job, tbl: string, rows: object[], exact: boolean) {
  await q.query(BULK_ON);
  await q.query(sql`
    insert into ver (tbl, uid, seq, branch, id, data, created, updated)
    select ${tbl}, r.uid, ${job.seq}, ${job.branch}, r.id, r.data,
      case
        when ${exact} then r.c
        else coalesce((select o.created from ver o where o.uid = r.uid and o.created is not null limit 1), r.c)
      end,
      case when ${exact} then r.u else ${NOW} end
    from jsonb_to_recordset(${JSON.stringify(rows)}) r(uid uuid, id text, data jsonb, c text, u text)
  `);
  if (!exact) noted('rows', () => ({ branch: job.branch, table: tbl, uids: null, n: rows.length })); // the piece, table-wide
}

// Reconcile: the package's rows at G (`g`), the Draft's rows at the base (`o`), those no package row matches by uid.
const ofG = (job: Job, tbl: string) => sql`g.branch = ${job.branch} and g.seq = ${job.seq} and g.tbl = ${tbl}`,
  atD = (job: Job) => visibleAt('o', { branch: job.branch, rev: job.base }),
  unmatched = (job: Job) =>
    sql`not exists (select from ver x where x.uid = o.uid and x.branch = ${job.branch} and x.seq = ${job.seq})`;

// Package rows whose uid a row of another table of the target holds.
export const ofOtherTable = async (q: Q, job: Job, tbl: string): Promise<{ id: string }[]> =>
  (
    await q.query(sql`
      select g.id from ver g
      where ${ofG(job, tbl)} and exists (select from ver o where o.uid = g.uid and o.tbl <> g.tbl)
      limit 10
    `)
  ).rows;
// Adoption: a package row with no version below re-keyed onto the unmatched Draft row holding its id (its uid and `created`).
export const adopt = async (q: Q, job: Job, tbl: string): Promise<{ uid: string }[]> =>
  (
    await q.query(sql`
      update ver g set uid = o.uid, created = o.created
      from ver o
      where ${ofG(job, tbl)} and o.tbl = ${tbl} and o.id = g.id and ${atD(job)} and ${unmatched(job)}
        and not exists (select from ver w ${lineageJoin('w', { branch: job.branch, rev: job.base })} where w.uid = g.uid)
      returning g.uid
    `)
  ).rows;
// Package rows whose id an unmatched Draft row holds.
export const clashing = async (q: Q, job: Job, tbl: string): Promise<{ id: string }[]> =>
  (
    await q.query(sql`
      select g.id
      from ver g
      join ver o on o.tbl = ${tbl} and o.id = g.id and o.uid <> g.uid and ${atD(job)}
      where ${ofG(job, tbl)} and ${unmatched(job)}
      limit 10
    `)
  ).rows;
// Mirror: up to `limit` Draft rows no package row matches.
export const onlyTarget = async (q: Q, job: Job, tbl: string, limit: number): Promise<{ uid: string; id: string }[]> =>
  (
    await q.query(sql`
      select o.uid, o.id from ver o
      where o.tbl = ${tbl} and o.id is not null and ${atD(job)} and ${unmatched(job)}
      limit ${limit}
    `)
  ).rows;

// Encode: a page of the rows at G of table `tbl` past the cursor (`op`: jobs.ts `from`), and their data written back.
export const encodePage = async (q: Q, job: Job, tbl: string, op: string) =>
  (
    await q.query(sql`
      select uid, id, data from ver
      where branch = ${job.branch} and seq = ${job.seq} and tbl = ${tbl} and id ${keyword(op)} ${job.cursor ?? ''}
      order by id limit ${constant(CHUNK)}
    `)
  ).rows;
export const writeEncoded = (q: Q, job: Job, rows: object[]) =>
  q.query(sql`
    update ver v set data = x.data
    from jsonb_to_recordset(${JSON.stringify(rows)}) x(uid uuid, data jsonb)
    where v.uid = x.uid and v.branch = ${job.branch} and v.seq = ${job.seq}
  `);

// Versions at G equal (id, data, note) to the row's version in the Draft leave; of table `tbl`, or of every table.
export async function unstageEqual(q: Q, job: Job, tbl: string | null) {
  await q.query(BULK_ON);
  await q.query(sql`
    delete from ver g
    where g.branch = ${job.branch} and g.seq = ${job.seq} and g.tbl::text <> ${CATALOG_SQL} and (${tbl}::uuid is null or g.tbl = ${tbl}::uuid)
      and exists (
        select from ver o
        where o.uid = g.uid and o.id = g.id and o.data = g.data and nullif(o.note, 'null') is not distinct from nullif(g.note, 'null')
          and ${atD(job)}
      )
  `);
}

// Rows per table counted from G against the Draft.
export const countedAtG = async (
  q: Q,
  job: Job,
): Promise<{ tbl: string; removed: number; added: number; changed: number }[]> =>
  (
    await q.query(sql`
      select g.tbl, count(*) filter (where g.id is null)::int as removed,
        count(*) filter (where g.id is not null and o.uid is null)::int as added,
        count(*) filter (where g.id is not null and o.uid is not null)::int as changed
      from ver g
      left join lateral (select o.uid from ver o where o.uid = g.uid and o.id is not null and ${atD(job)} limit 1) o on true
      where g.branch = ${job.branch} and g.seq = ${job.seq} and g.tbl::text <> ${CATALOG_SQL}
      group by g.tbl
    `)
  ).rows;

// The kind's derive pass: the rows at G. Its copy: rows as stored, for the migration's transform to override.
export const atG = (job: Job) => sql`v.seq = ${job.seq}`;
export const AS_STORED = { joins: '', out: 's.data', bad: [] as string[] };
