import sql from 'sql-template-tag';
import { BULK_ON, CATALOG_SQL } from '../../../versioning/versions/index.ts';
import { constant, keyword, type Q } from '../../../foundation/db/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';
import { atD } from './fragments.ts';

const CHUNK = 2000; // rows per `encode` step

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
