// The rows recorded for replay (`dirty`): written at D while a job runs, by the `mark_dirty` trigger or by a job.
import sql from 'sql-template-tag';
import { visibleAt } from '../../../versioning/versions/index.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';

// Inside a job: rows of table `tbl` (by uid; null = all) to recompute at its generation before the switch.
export const later = (q: Q, job: string, p: Point, { tbl, uids }: { tbl: string; uids: string[] | null }) =>
  q.query(sql`
    insert into dirty (job, uid, own)
    select ${job}, v.uid, false
    from ver v
    where v.tbl = ${tbl} and (${uids}::uuid[] is null or v.uid = any(${uids}::uuid[])) and ${visibleAt('v', p)}
  `);

export const dirtyCount = async (q: Q, job: string) =>
  Number((await q.query(sql`select count(*) from dirty where job = ${job}`)).rows[0].count);

// The first `limit` recorded rows, taken off the record.
export const takeDirty = async (q: Q, job: string, limit: number) =>
  (
    await q.query(sql`
      delete from dirty
      where job = ${job} and n in (select n from dirty where job = ${job} order by n limit ${limit})
      returning uid, own
    `)
  ).rows as { uid: string; own: boolean }[];

// A group that refused, back on the record.
export const requeueDirty = (q: Q, job: string, group: string[], own: string[]) =>
  q.query(sql`insert into dirty (job, uid, own) select ${job}, u, u = any(${own}) from unnest(${group}::uuid[]) u`);

export const forgetDirty = (q: Q, job: string) => q.query(sql`delete from dirty where job = ${job}`);
