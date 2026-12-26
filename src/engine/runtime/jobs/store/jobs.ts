// The job table: the queue and the callers' views (../jobs/control.ts), the worker's steps (../jobs/), the guard table's reads (../guards.ts),
// and what a Draft owes (`stale`).
import sql, { empty, raw, type Sql } from 'sql-template-tag';
import type { Enqueue } from '../../plugin-host/plugin.ts';
import { KINDS, type Job, type Traits } from '../jobs.ts';
import type { Q } from '../../../foundation/db/store.ts';
import { CATALOG_SQL, visibleAt } from '../../../versioning/versions/store/fragments.ts';
import { constant, keyword } from '../../../foundation/db/store/fragments.ts';
import { taking, type Lease } from './leases.ts';

export const UNFINISHED = ['new', 'run', 'sweep', 'clean', 'step']; // step: a retention job past its start (retention.ts)
export const TRIES = 3;
const KEEP = 100; // finished jobs a branch keeps
// A keyed (coalescing) job waits for a quiet spell, up to HOLD (interval literals).
const QUIET = raw(`interval '200ms'`),
  HOLD = raw(`interval '30s'`),
  LONGEST_WAIT = raw(`interval '60s'`); // a retry waits a second per failed try, up to this
// Job states and kinds by trait (contract/jobs.ts) as SQL literals from code: a list `('a', 'b')` (a literal: the partial
// index on unfinished jobs serves it) and an array `'{a,b}'`.
const kindsWith = (has: (t: Traits) => boolean) => Object.keys(KINDS).filter((k) => has(KINDS[k]));
const list = (words: string[]) => raw(`(${words.map((k) => `'${k}'`).join(', ')})`),
  array = (words: string[]) => raw(`'{${words}}'`);
const STEPS = list(kindsWith((t) => t.stepped)); // the step kinds (retention.ts)
export const UPKEEP = list(kindsWith((t) => t.lane === 'upkeep')); // maintenance of a branch's history: in order among themselves, beside its jobs
export const UPKEEP_KINDS = array(kindsWith((t) => t.lane === 'upkeep'));
const FIXED = list(kindsWith((t) => !t.cancellable)),
  UNGUARDED = array(kindsWith((t) => !t.guarded)),
  UNLISTED = array(kindsWith((t) => !t.listed));
const OPEN = list(UNFINISHED);
const ASYNC = sql`select set_config('synchronous_commit', 'off', true)`; // the transaction it runs in commits without waiting for the flush

// The worker's pick: unfinished jobs, each behind the earlier ones of its branch and lane, after the job served `last`
// (`draftFirst`: Draft jobs first); the lanes take turns, round robin inside each (an index job outside that order: it
// neither waits for nor holds back the others; a squash or a seal waits only for the squashes and seals of its branch).
export const pickStatement = (last: string, draftFirst: boolean) => sql`
  select id
  from job j
  where state in ${OPEN} and retry_at <= now()
    and (
      kind = 'index'
      or not exists (
        select from job o
        where o.branch = j.branch and o.id < j.id and o.state in ${OPEN} and o.kind <> 'index'
          and (o.kind in ${UPKEEP}) = (j.kind in ${UPKEEP})
      )
    )
  order by (kind in ${UPKEEP}) = ${draftFirst}, id <= ${last}, id
  limit 50`;
export const pick = async (q: Q, last: string, draftFirst: boolean) =>
  (await q.query(pickStatement(last, draftFirst))).rows as { id: string }[];

// A job id is found only among the jobs of the caller's project (a deleted branch's: not found).
const ofProject = (project: number) =>
  sql`branch in (select id from branch where project = ${project} and deleted is null)`;

// The queue (control.ts): a new job (none when a new one has the key), a keyed one's quiet spell moved, the finished
// ones beyond KEEP removed.
export const insertJob = async (q: Q, branch: number, e: Enqueue) => {
  const key = e.key ?? null;
  return (
    await q.query(sql`
      insert into job (branch, kind, key, tables, args, dry, retry_at)
      values (${branch}, ${e.kind}, ${key}, ${e.tables ?? []}, ${e.args ?? {}}, ${!!e.dry},
        now() + case when ${key}::text is null then interval '0' else ${QUIET} end)
      on conflict (branch, key) where state = 'new' do nothing
      returning id
    `)
  ).rows[0];
};
export const quietKeyed = async (q: Q, branch: number, key: string | undefined) =>
  (
    await q.query(sql`
      with w as (
        update job set retry_at = greatest(retry_at, least(now() + ${QUIET}, queued + ${HOLD}))
        where id = (select id from job where branch = ${branch} and key = ${key} and state = 'new' for no key update skip locked)
        returning id
      )
      select id from w
      union all
      select id from job where branch = ${branch} and key = ${key} and state = 'new'
      limit 1
    `)
  ).rows[0];
// A request's job stays.
export const pruneFinished = (q: Q, branch: number) =>
  q.query(sql`
    delete from job
    where branch = ${branch} and state <> all(${UNFINISHED})
      and id <= (select id from job where branch = ${branch} and state <> all(${UNFINISHED}) order by id desc offset ${constant(KEEP)} limit 1)
      and not exists (select from request where result #>> '{}' = job.id::text)
  `);

// The job taken for one attempt (leases.ts), a try charged before the step (false: another attempt holds it).
export const claimJob = async (q: Q, id: string, l: Lease) =>
  !!(
    await q.query(sql`
      with l as (${taking(`job:${id}`, l)})
      update job set tries = tries + 1, started = coalesce(started, now())
      from (${ASYNC}) unflushed
      where id = ${id} and exists (select from l)
    `)
  ).rowCount;
// A job's row locked: taken for a step (`no key update`), or against every other writer (`update`).
const lockedJob = (q: Q, id: string, mode: 'update' | 'no key update') =>
  q.query<Job>(sql`select * from job where id = ${id} for ${keyword(mode)}`);
export const takeJob = async (q: Q, id: string) => (await lockedJob(q, id, 'no key update')).rows[0];
export const lockJob = (q: Q, id: string) => lockedJob(q, id, 'update');
// A job's state (none: it is gone).
export const stateOf = async (q: Q, id: string) =>
  (await q.query(sql`select state from job where id = ${id}`)).rows[0] as { state: string } | undefined;
// The transaction it runs in commits without waiting for the flush.
export const unflushed = (q: Q) => q.query(ASYNC);
// A lock wait that timed out: retried.
export const clearTries = (q: Q, id: string) => q.query(sql`update job set tries = 0 where id = ${id}`);
// A refusal (`refused`) fails the job; anything else is retried with back-off, and fails it after TRIES. The error is the
// job's only when it ends it; until then it is the retry's, with the count (a step that passes clears it). A step kind, a
// sweep and a cleanup are never failed: their back-off stops growing at LONGEST_WAIT.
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
// A job done: an index job (its error cleared), or one at the end of its sweep (`swept`: only from state sweep).
const jobDone = (q: Q, id: string, swept: boolean) =>
  q.query(sql`
    update job set state = 'done', tries = 0, retry = null${swept ? empty : sql`, error = null`}
    where id = ${id}${swept ? sql` and state = 'sweep'` : empty}
  `);
export const sweptDone = (q: Q, id: string) => jobDone(q, id, true);
export const saveStep = (q: Q, job: Job, done: boolean) =>
  q.query(sql`
    update job set state = case when ${done} then 'done' else 'step' end, plan = ${job.plan}, scanned = ${job.scanned},
      applied = ${job.applied}, tries = 0, error = null, retry = null
    where id = ${job.id}
  `);
export const indexDone = (q: Q, id: string) => jobDone(q, id, false);

// The callers' views: a job's end, its cancel, its info, whether it is gone.
// A job of the caller's project: its state, kind, end (error, plan).
const jobOf = async (q: Q, project: number, id: string) =>
  (await q.query(sql`select state, kind, error, plan from job where id = ${id} and ${ofProject(project)}`)).rows[0];
export const endOf = jobOf;
export const cancelJob = async (q: Q, project: number, id: string, error: object) =>
  (
    await q.query(sql`
      update job set state = case when state = 'new' then 'cancelled' else 'clean' end, error = ${error}
      where id = ${id} and state in ('new', 'run') and kind not in ${FIXED} and ${ofProject(project)}
      returning id
    `)
  ).rows[0];
export const kindOf = jobOf;
// Exact: the Draft's rows have no statistics yet.
// `orphans`: the tables written in the Draft, whose indexes go at its end when no version of them is left.
export const revertJob = async (q: Q, branch: number, rev: string, orphans: string[]) =>
  (
    await q.query(sql`
      insert into job (branch, kind, state, base, seq, total, args)
      values (${branch}, 'revert', 'clean', ${rev}::bigint - 1, ${rev}, (select count(*) from ver where branch = ${branch} and seq = ${rev}),
        ${{ orphans }})
      returning id
    `)
  ).rows[0];
// Jobs with their rows waiting for replay and their time so far, in id order (`limit`: at most so many).
const info = async (q: Q, where: Sql, limit: number | null = null) =>
  (
    await q.query(sql`
      select j.*, (select count(*) from dirty d where d.job = j.id)::int as dirty,
        extract(epoch from now() - j.started)::float as elapsed
      from job j
      where ${where}
      order by j.id
      limit ${limit}
    `)
  ).rows;
// A branch's unfinished jobs (`finished`: its finished ones) after job `after`. A seal: no caller holds its id.
export const branchJobs = (q: Q, branch: number, o: { finished?: boolean; after?: string }, limit: number) =>
  info(
    q,
    sql`j.branch = ${branch} and j.id > ${o.after ?? '0'}::bigint and j.kind <> all(${UNLISTED})
      and j.state ${o.finished ? sql`<> all` : sql`= any`}(${array(UNFINISHED)})`,
    limit,
  );
export const oneJob = (q: Q, project: number, id: string) =>
  info(q, sql`j.id = ${/^\d+$/.test(id) ? id : -1} and j.${ofProject(project)}`);
export const exists = async (q: Q, id: string) => !!(await stateOf(q, id));

// The guard table's reads: the first job of the branch in `states` (of `kinds`, any but maintenance when null), the tables
// a Draft owes a recompute, whether it holds or queues a migration.
export const firstJobIn = (q: Q, b: number, states: string[], kinds: string[] | null) =>
  firstJob(q, [b], states, kinds, UNGUARDED);
// The first job of these branches in `states`, of `kinds` (null: any), of no kind in `except`.
export const firstJob = async (q: Q, branches: number[], states: string[], kinds: string[] | null, except: Sql) =>
  (
    await q.query(sql`
      select id, state from job
      where branch = any(${branches}) and state = any(${states}) and kind = any(coalesce(${kinds}, array[kind])) and kind <> all(${except})
      order by id limit 1
    `)
  ).rows[0] as { id: string; state: string } | undefined;
export const staleTables = async (q: Q, b: number) =>
  (await q.query(sql`select tbl from stale where branch = ${b}`)).rows as { tbl: string }[];
// Whether the Draft holds a migration, and a migration job not run yet (its id).
export const migrationHeld = async (q: Q, b: number) =>
  (
    await q.query(sql`
      select migrated, (select id from job where branch = ${b} and kind in ('migrate', 'upgrade') and not dry and state in ('new', 'run') limit 1) as job
      from branch
      where id = ${b}
    `)
  ).rows[0] as { migrated: boolean; job: string | null };
// A recompute job failed: the Draft owes its tables; one switched: it owes them no more.
export const owe = (q: Q, branch: number, tables: string[]) =>
  q.query(sql`insert into stale select ${branch}, unnest(${tables}::uuid[]) on conflict do nothing`);
export const settle = (q: Q, branch: number, tables: string[]) =>
  q.query(sql`delete from stale where branch = ${branch} and tbl = any(${tables}::uuid[])`);

// Names of these tables (by uid) in the Draft of the branch, in name order.
export const tableNames = async (q: Q, branch: number, uids: string[]): Promise<string[]> =>
  (
    await q.query(sql`
      select v.id
      from ver v
      join branch b on b.id = ${branch}
      where v.tbl = ${CATALOG_SQL} and v.uid = any(${uids}::uuid[]) and ${visibleAt('v', { branch: sql`b.id`, rev: sql`b.draft` })}
      order by v.id
    `)
  ).rows.map((r) => r.id);

// A finished maintenance job removes its own row (retention.ts).
export const dropJob = (q: Q, job: string) => q.query(sql`delete from job where id = ${job}`);
