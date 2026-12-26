// The SQL of jobs (../jobs.ts) on row versions: a job's generation G above the Draft number D (its `base`) of a branch,
// the rows recorded for replay (`dirty`), and the kinds' fragments (kinds.ts).
import sql, { empty, type Sql } from 'sql-template-tag';
import { run, whereSql } from '../../../data/reads/store/query.ts';
import { JOB_CHUNK, from, page, walked, type Group } from './chunks.ts';
import { seen } from '../../../versioning/versions/store/versions.ts';
import {
  BULK_OFF,
  BULK_ON,
  INSERT_VERSION,
  ON_VERSION_CONFLICT,
  visibleAt,
} from '../../../versioning/versions/store/fragments.ts';
import { constant, keyword } from '../../../foundation/db/store/fragments.ts';
import type { Point, Q } from '../../../foundation/db/store.ts';
import type { Copy, Row } from '../../jobs/jobs.ts';

type Gen = { id: string; branch: number; base: string; seq: string | null };
type Paged = Gen & { cursor: string | null };
// The job's Draft D and its generation G, as readers.
const atD = (job: Gen) => ({ branch: job.branch, rev: job.base }),
  atG = (job: Gen) => ({ branch: job.branch, rev: job.seq });

// Inside a job: rows of table `tbl` (by uid; null = all) to recompute at its generation before the switch.
export const later = (q: Q, job: string, p: Point, tbl: string, uids: string[] | null) =>
  q.query(sql`
    insert into dirty (job, uid, own)
    select ${job}, v.uid, false
    from ver v
    where v.tbl = ${tbl} and (${uids}::uuid[] is null or v.uid = any(${uids}::uuid[])) and ${visibleAt('v', p)}
  `);

// Draft rows of table `tbl` (as at D) chosen by `by` ($5…), written at G through `spec` (as they are without one), in one
// statement. Returns the rows read, the last id, ids `spec` cannot take, counts.
// Text, not an `sql` template (a named exception): the transform of `spec` (transform.ts) is SQL text generated with its
// literals, and refers to the statement's parameters by number ($1 the branch, $2 D, $3 the table, $4 G).
export async function copy(q: Q, job: Gen, tbl: string, by: string, params: unknown[], spec?: Copy) {
  const { joins = '', out = 's.data', bad = [], count = [] } = spec ?? {},
    heldAtG = (uid: string) => `exists (select from ver g where g.uid = ${uid} and g.branch = $1 and g.seq = $4)`,
    fresh = spec?.fresh ? `and not ${heldAtG('v.uid')}` : '',
    changed = spec?.changed ? `where t.out is distinct from t.data or ${heldAtG('t.uid')}` : '';
  for (const f of spec?.fns ?? []) await q.query(f);
  await q.query(BULK_ON);
  const {
    rows: [r],
  } = await q.query(
    `with s as (
      select v.uid, v.id, v.data, v.note, v.created, v.updated
      from ver v
      where v.tbl = $3 and ${seen('v', '$1', '$2')} ${fresh} and ${by}
    ),
    t as (
      select s.uid, s.id, s.data, s.note, s.created, s.updated, ${out} as out, ${bad.join(' or ') || 'false'} as bad,
        ${spec?.lost ?? 'false'} as lost ${count.map((x, i) => `, ${x} as c${i}`).join('')}
      from s
      ${joins}
    ),
    w as (
      ${INSERT_VERSION.text}
      select $3, uid, $4, $1, id, out, note, created, updated from t ${changed}
      ${ON_VERSION_CONFLICT.text}, created = excluded.created, updated = excluded.updated
    )
    select count(*)::int as n, max(id) as last, coalesce(array_agg(id order by id) filter (where bad), '{}') as bad,
      coalesce(array_agg(id) filter (where lost), '{}') as lost,
      array[${count.map((_, i) => `count(*) filter (where c${i})::int`).join(', ')}]::int[] as counts
    from t`,
    [job.branch, job.base, tbl, job.seq, ...params],
  );
  await q.query(BULK_OFF);
  return r;
}

// A job's expected rows of table `tbl`: the planner's count of its versions times the share of them the job's Draft shows
// and `match` takes, from a sample in uid order (uids are random; `ended` may wait for a seal; a jsonpath filter has no statistics).
export async function estimate(q: Q, job: Gen, tbl: string, match: Sql = sql`true`): Promise<number> {
  const [
    {
      'QUERY PLAN': [{ Plan: plan }],
    },
  ] = await run(q, sql`explain (format json) select from ver v where v.tbl = ${tbl}`);
  const [{ f }] = await run(
    q,
    sql`
      select coalesce(avg((${match} and ${visibleAt('v', atD(job))})::int), 0)::float as f
      from (select * from ver v where v.tbl = ${tbl} order by v.uid limit 5000) v
    `,
  );
  return Math.round(plan['Plan Rows'] * f);
}

// Rows at the generation (G over D over Head) chosen by `by`, each with `hit` = `match`; `unreplayed`: not waiting for replay.
export const generation = (
  q: Q,
  job: Gen,
  match: Sql = sql`false`,
  by: Sql,
  tail = sql``,
  unreplayed = false,
): Promise<Row[]> =>
  run(
    q,
    sql`
      select v.uid, v.tbl, v.id, v.data, v.note, ${match} as hit
      from ver v
      where ${by} ${unreplayed ? sql`and not exists (select from dirty d where d.job = ${job.id} and d.uid = v.uid and d.own)` : sql``}
        and ${visibleAt('v', atG(job))}
      ${tail}
    `,
  );

// Row `uid` removed at point `p`, by uid (another row may show its id there).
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

// The ids these rows hold at G are freed (users may have swapped them at D).
export const freeIds = (q: Q, job: Gen, uids: string[]) =>
  q.query(
    sql`update ver set id = null where branch = ${job.branch} and seq = ${job.seq} and uid = any(${uids}::uuid[])`,
  );

// One sweep step: up to `n` rows left at D folded into G (one that has a version at G goes, the others are renumbered).
// Returns how many it took.
export async function fold(q: Q, job: Gen, n: number): Promise<number> {
  await q.query(BULK_ON);
  const uids = (
    await q.query(sql`select uid from ver where branch = ${job.branch} and seq = ${job.base} limit ${n}`)
  ).rows.map((r) => r.uid);
  if (!uids.length) return 0;
  const leftAtD = sql`branch = ${job.branch} and seq = ${job.base} and uid = any(${uids}::uuid[])`;
  // + 0: by the primary key only
  await q.query(sql`
    delete from ver d
    where ${leftAtD} and exists (select from ver g where g.uid = d.uid and g.branch + 0 = ${job.branch} and g.seq = ${job.seq})
  `);
  await renumber(q, job.branch, job.base, job.seq, uids);
  return uids.length;
}

// The versions of the branch written at `at` (of rows `uids` when given) take number `to`.
const renumber = (q: Q, branch: number, at: unknown, to: unknown, uids?: string[]) =>
  q.query(sql`
    update ver set seq = ${to}
    where branch = ${branch} and seq = ${at}${uids ? sql` and uid = any(${uids}::uuid[])` : empty}
  `);

// The switch of a small job into a larger Draft: the job's rows at G replace their versions at D and take D's number,
// so the sweep has nothing to fold; the Draft changed under the same number, so its version moves (a touch row). False, and
// nothing done, when G holds more than SMALL rows, or no fewer than D.
const SMALL = 1000;
export async function foldDown(q: Q, job: Gen): Promise<boolean> {
  const counted = (seq: unknown) =>
    sql`(select count(*) from (select from ver where branch = ${job.branch} and seq = ${seq} limit ${constant(SMALL + 1)}) x)::int`;
  const {
    rows: [n],
  } = await q.query(sql`select ${counted(job.base)} as d, ${counted(job.seq)} as g`);
  const smaller = n.g <= SMALL && n.g < n.d;
  if (!smaller) return false;
  await q.query(BULK_ON);
  await q.query(sql`
    delete from ver
    where branch = ${job.branch} and seq = ${job.base}
      and uid = any(array(select uid from ver where branch = ${job.branch} and seq = ${job.seq}))
  `);
  await renumber(q, job.branch, job.seq, job.base);
  await q.query(sql`insert into touch (branch, draft) values (${job.branch}, ${job.base})`);
  return true;
}

// One clean step: the next page of the job's rows, seq in (lo, hi] = (base, seq], deleted (nobody else writes there). The page
// of the seal and the squash (pass 0 rows, pass 1 removals) starts at its cursor, past the entries earlier steps deleted.
// Returns how many and the cursor (null: the pass is walked).
export async function drop(q: Q, branch: number, g: Group): Promise<{ n: number; cursor: string[] | null }> {
  const { n, counted } = page(branch, g);
  await q.query(BULK_ON);
  const {
    rows: [r],
  } = await q.query(sql`
    with ${n},
    d as (delete from ver v using n where v.uid = n.uid and v.branch = ${branch} and v.seq = n.seq)
    select ${counted}
  `);
  return walked(r);
}

// A transform pass's page: the next Draft rows of `tbl` after the job's cursor, in id order, copied into G.
export const copyPage = (q: Q, job: Paged, tbl: string, spec?: Copy) =>
  copy(q, job, tbl, `v.id ${from(job)} $5 order by v.id limit ${JOB_CHUNK}`, [job.cursor ?? ''], spec);
// Rows a user wrote at D meanwhile (`uids`), copied into G.
export const copyRows = (q: Q, job: Gen, tbl: string, uids: string[], spec?: Copy) =>
  copy(q, job, tbl, 'v.uid = any($5::uuid[])', [uids], spec);

// A derive pass's page: rows of `tbl` at G after the job's cursor (with `only`, those `match` takes), in id order, not
// waiting for replay.
export const derivePage = (q: Q, job: Paged, tbl: string, match: Sql | undefined, only: boolean) =>
  generation(
    q,
    job,
    match,
    sql`v.tbl = ${tbl} and v.id ${keyword(from(job))} ${job.cursor ?? ''} ${only ? sql`and ${match!}` : sql``}`,
    sql`order by v.id limit ${JOB_CHUNK}`,
    true,
  );
// Rows `uids` at G.
export const generationOf = (q: Q, job: Gen, match: Sql | undefined, uids: string[]) =>
  generation(q, job, match, sql`v.uid = any(${uids}::uuid[])`);

// The rows a bulk job changes (kinds.ts): of table `tbl`, the resolved `uids` or those `where` takes.
export const bulkMatch = (tbl: string, uids: string[] | undefined, where: any) =>
  sql`(v.tbl = ${tbl}::uuid and (${uids ? sql`v.uid = any(${uids}::uuid[])` : whereSql(where)}))`;

// The job's writes keep the times a row has at G.
export const keepTimes = (q: Q) => q.query(sql`set local revisium.keep = 'on'`);

// The branch's Draft number D and a fresh generation number G.
export const nextGeneration = async (q: Q, branch: number) =>
  (await q.query(sql`select draft, nextval('seq') as g from branch where id = ${branch}`)).rows[0];

// Rows recorded for replay.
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
