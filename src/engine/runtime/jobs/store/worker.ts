import sql, { empty, raw } from 'sql-template-tag';
import { type Q, constant, keyword } from '../../../foundation/db/index.ts';
import type { Job } from '../types.ts';
import { TRIES } from '../states.ts';
import { APART, OPEN, STEPS, UPKEEP } from './literals.ts';
import { jobLease, taking, type Lease } from './leases.ts';

// A retry waits a second per failed try, up to this.
const LONGEST_WAIT = raw(`interval '60s'`);

// The transaction it runs in commits without waiting for the flush.
const ASYNC = sql`select set_config('synchronous_commit', 'off', true)`;

// Each job behind the earlier ones of its branch and lane, after the job served `last`, the lanes taking turns; index
// builds are the build lane's.
export const pickStatement = (last: string, draftFirst: boolean) => sql`
  select id
  from job j
  where state in ${OPEN} and retry_at <= now() and kind not in ${APART}
    and not exists (
      select from job o
      where o.branch = j.branch and o.id < j.id and o.state in ${OPEN} and o.kind not in ${APART}
        and (o.kind in ${UPKEEP}) = (j.kind in ${UPKEEP})
    )
  order by (kind in ${UPKEEP}) = ${draftFirst}, id <= ${last}, id
  limit 50`;

export const pick = async (q: Q, last: string, draftFirst: boolean) =>
  (await q.query(pickStatement(last, draftFirst))).rows as { id: string }[];

// The index builds in the order they were queued, after the one served `last`.
export const pickBuild = async (q: Q, last: string) =>
  (
    await q.query(sql`
      select id from job
      where state in ${OPEN} and retry_at <= now() and kind in ${APART}
      order by id <= ${last}, id
      limit 50
    `)
  ).rows as { id: string }[];

// What the claim changed: `first` when it began the job (it had no `started`). Undefined: another attempt holds the
// job, or its step. The job row is locked before the lease, as a step locks them, and skipped when a step holds it.
export const claimJob = async (q: Q, id: string, l: Lease): Promise<Claim | undefined> =>
  (
    await q.query(sql`
      with j as (select started from job where id = ${id} for no key update skip locked),
        l as (${taking(jobLease(id), l, sql`exists (select from j)`)})
      update job set tries = tries + 1, started = coalesce(started, now())
      from (${ASYNC}) unflushed
      where id = ${id} and exists (select from l)
      returning (select started is null from j) as first
    `)
  ).rows[0];

export type Claim = { first: boolean };

const lockedJob = (q: Q, id: string, mode: 'update' | 'no key update') =>
  q.query<Job>(sql`select * from job where id = ${id} for ${keyword(mode)}`);

// Bigint arrives as text.
export const takeJob = async (q: Q, id: string): Promise<Job> => {
  const job = (await lockedJob(q, id, 'no key update')).rows[0];
  if (job) {
    Object.assign(job, { scanned: Number(job.scanned), applied: Number(job.applied) });
  }
  return job;
};

export const lockJob = (q: Q, id: string) => lockedJob(q, id, 'update');

export const stateOf = async (q: Q, id: string) =>
  (await q.query(sql`select state from job where id = ${id}`)).rows[0] as { state: string } | undefined;

export const unflushed = (q: Q) => q.query(ASYNC);

export const clearTries = (q: Q, id: string) => q.query(sql`update job set tries = 0 where id = ${id}`);

// What the claim changed, undone for an attempt that was stopped, not failed: its try, and the start of a job it began.
export const unclaim = (q: Q, id: string, claim: Claim) =>
  q.query(sql`
    update job set tries = greatest(tries - 1, 0), started = case when ${claim.first} then null else started end
    where id = ${id}
  `);

// The error is the job's only when it ends it; until then it is the retry's, with the count. A step kind, a sweep and
// a cleanup are never failed: their back-off stops growing at LONGEST_WAIT.
export function failJob(q: Q, id: string, error: object, refused: boolean) {
  const ends = sql`(${refused} or tries >= ${constant(TRIES)}) and state in ('new', 'run') and kind not in ${STEPS}`;
  return q.query(sql`
    update job set error = case when ${ends} then ${error}::json else error end,
      state = case when ${ends} then (case when kind = 'index' then 'failed' else 'clean' end) else state end,
      retry = case when ${ends} then null else json_build_object('count', tries, 'error', ${error}::json) end,
      retry_at = case when ${ends} then now() else now() + least(tries * interval '1 second', ${LONGEST_WAIT}) end
    where id = ${id}
  `);
}

export const saveJob = (q: Q, j: Job) =>
  q.query(sql`
    update job set state = ${j.state}, base = ${j.base}, seq = ${j.seq}, plan = ${j.plan}, pass = ${j.pass}, cursor = ${j.cursor},
      scanned = ${j.scanned}, applied = ${j.applied}, error = ${j.error}, total = ${j.total}, tries = 0, retry = null
    where id = ${j.id}
  `);

// `swept`: only from state sweep, its error kept; else an index job, its error cleared.
const jobDone = (q: Q, id: string, swept: boolean) =>
  q.query(sql`
    update job set state = 'done', tries = 0, retry = null${swept ? empty : sql`, error = null`}
    where id = ${id}${swept ? sql` and state = 'sweep'` : empty}
  `);

export const sweptDone = (q: Q, id: string) => jobDone(q, id, true);

export const indexDone = (q: Q, id: string) => jobDone(q, id, false);

// `tried`: the step leaves work after its commit, whose success clears the tries and the retry instead (`passed`).
export const saveStep = (q: Q, job: Job, done: boolean, tried: boolean) =>
  q.query(sql`
    update job set state = case when ${done} then 'done' else 'step' end, plan = ${job.plan}, scanned = ${job.scanned},
      applied = ${job.applied}, error = null,
      tries = case when ${tried} then tries else 0 end, retry = case when ${tried} then retry end
    where id = ${job.id}
  `);

export const passed = (q: Q, id: string) => q.query(sql`update job set tries = 0, retry = null where id = ${id}`);
