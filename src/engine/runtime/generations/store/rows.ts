import sql, { type Sql } from 'sql-template-tag';
import { visibleAt } from '../../../versioning/versions/index.ts';
import { keyword, type Point, type Q } from '../../../foundation/db/index.ts';
import type { Row } from '../types.ts';
import { JOB_CHUNK, from } from './chunks.ts';
import { atD, atG, type Gen, type Paged } from './points.ts';

// `unreplayed`: not waiting for replay.
type Which = { by: Sql; tail?: Sql; unreplayed?: boolean };

// Rows at the generation (G over D over Head), each with `hit` = `match`.
const generation = async (q: Q, job: Gen, match: Sql = sql`false`, { by, tail = sql``, unreplayed = false }: Which) =>
  (
    await q.query<Row>(sql`
      select v.uid, v.tbl, v.id, v.data, v.note, ${match} as hit
      from ver v
      where ${by} ${unreplayed ? sql`and not exists (select from dirty d where d.job = ${job.id} and d.uid = v.uid and d.own)` : sql``}
        and ${visibleAt('v', atG(job))}
      ${tail}
    `)
  ).rows;

// A derive pass's page: rows of `tbl` at G after the job's cursor (with `only`, those `match` takes), in id order, not
// waiting for replay.
export const derivePage = (q: Q, job: Paged, tbl: string, kind: { match?: Sql; only: boolean }) =>
  generation(q, job, kind.match, {
    by: sql`v.tbl = ${tbl} and v.id ${keyword(from(job))} ${job.cursor ?? ''} ${kind.only ? sql`and ${kind.match!}` : sql``}`,
    tail: sql`order by v.id limit ${JOB_CHUNK}`,
    unreplayed: true,
  });

export const generationOf = (q: Q, job: Gen, match: Sql | undefined, uids: string[]) =>
  generation(q, job, match, { by: sql`v.uid = any(${uids}::uuid[])` });

// A job's expected rows of table `tbl`: the planner's count of its versions times the share of them the job's Draft
// shows and `match` takes, from a sample in uid order (uids are random; a jsonpath filter has no statistics).
export async function estimate(q: Q, job: Gen, tbl: string, match: Sql = sql`true`): Promise<number> {
  const {
    rows: [
      {
        'QUERY PLAN': [{ Plan: plan }],
      },
    ],
  } = await q.query(sql`explain (format json) select from ver v where v.tbl = ${tbl}`);
  const {
    rows: [{ f }],
  } = await q.query(
    sql`
      select coalesce(avg((${match} and ${visibleAt('v', atD(job))})::int), 0)::float as f
      from (select * from ver v where v.tbl = ${tbl} order by v.uid limit 5000) v
    `,
  );
  return Math.round(plan['Plan Rows'] * f);
}

// Row `uid` removed at point `p`, by uid: another row may show its id there.
export const removeAt = (q: Q, p: Point, tbl: string, uid: string) =>
  q.query(sql`
    insert into ver (tbl, uid, seq, branch, id, data) values (${tbl}, ${uid}, ${p.rev}, ${p.branch}, null, null)
    on conflict (uid, branch, seq) do update set id = null, data = null, note = null
  `);

// Rows of table `tbl` the job removed at G, by uid after `after` (a chunk), each as it was at D.
export const removedAt = async (q: Q, job: Gen, tbl: string, after: string | null) =>
  (
    await q.query(sql`
      select g.uid, d.id, d.data
      from ver g
      cross join lateral (
        select v.id, v.data from ver v where v.uid = g.uid and v.id is not null and ${visibleAt('v', atD(job))} limit 1
      ) d
      where g.branch = ${job.branch} and g.seq = ${job.seq} and g.tbl = ${tbl} and g.id is null
        and (${after}::uuid is null or g.uid > ${after})
      order by g.uid
      limit 2000
    `)
  ).rows as { uid: string; id: string; data: any }[];

// Users may have swapped them at D.
export const freeIds = (q: Q, job: Gen, uids: string[]) =>
  q.query(
    sql`update ver set id = null where branch = ${job.branch} and seq = ${job.seq} and uid = any(${uids}::uuid[])`,
  );
