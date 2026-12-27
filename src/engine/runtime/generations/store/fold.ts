import sql, { empty } from 'sql-template-tag';
import { BULK_ON } from '../../../versioning/versions/index.ts';
import { constant, type Q } from '../../../foundation/db/index.ts';
import { page, walked, type Group } from './chunks.ts';
import type { Gen } from './points.ts';

// G holds more rows than this: no fold down.
const SMALL = 1000;

// The branch's Draft number D and a fresh generation number G.
export const nextGeneration = async (q: Q, branch: number) =>
  (await q.query(sql`select draft, nextval('seq') as g from branch where id = ${branch}`)).rows[0];

// Its writes keep the times a row has at G.
export const keepTimes = (q: Q) => q.query(sql`set local revisium.keep = 'on'`);

// One sweep step: up to `n` rows left at D folded into G (one that has a version at G goes, the others are
// renumbered). Returns how many it took.
export async function fold(q: Q, job: Gen, n: number): Promise<number> {
  await q.query(BULK_ON);
  const uids = (
    await q.query(sql`select uid from ver where branch = ${job.branch} and seq = ${job.base} limit ${n}`)
  ).rows.map((r) => r.uid);
  if (!uids.length) {
    return 0;
  }
  const leftAtD = sql`branch = ${job.branch} and seq = ${job.base} and uid = any(${uids}::uuid[])`;
  // + 0: by the primary key only
  await q.query(sql`
    delete from ver d
    where ${leftAtD} and exists (select from ver g where g.uid = d.uid and g.branch + 0 = ${job.branch} and g.seq = ${job.seq})
  `);
  await renumber(q, job.branch, { at: job.base, to: job.seq }, uids);
  return uids.length;
}

// The versions of the branch written at `at` (of rows `uids` when given) take number `to`.
const renumber = (q: Q, branch: number, { at, to }: { at: unknown; to: unknown }, uids?: string[]) =>
  q.query(sql`
    update ver set seq = ${to}
    where branch = ${branch} and seq = ${at}${uids ? sql` and uid = any(${uids}::uuid[])` : empty}
  `);

// The switch of a small job into a larger Draft: the job's rows at G replace their versions at D and take D's number,
// so the sweep has nothing to fold; the Draft changed under the same number, so its version moves (a touch row). False,
// and nothing done, when G holds more than SMALL rows, or no fewer than D.
export async function foldDown(q: Q, job: Gen): Promise<boolean> {
  const counted = (seq: unknown) =>
    sql`(select count(*) from (select from ver where branch = ${job.branch} and seq = ${seq} limit ${constant(SMALL + 1)}) x)::int`;
  const {
    rows: [n],
  } = await q.query(sql`select ${counted(job.base)} as d, ${counted(job.seq)} as g`);
  const smaller = n.g <= SMALL && n.g < n.d;
  if (!smaller) {
    return false;
  }
  await q.query(BULK_ON);
  await q.query(sql`
    delete from ver
    where branch = ${job.branch} and seq = ${job.base}
      and uid = any(array(select uid from ver where branch = ${job.branch} and seq = ${job.seq}))
  `);
  await renumber(q, job.branch, { at: job.seq, to: job.base });
  await q.query(sql`insert into touch (branch, draft) values (${job.branch}, ${job.base})`);
  return true;
}

// One clean step: the next page of the job's rows, seq in (lo, hi] = (base, seq], deleted (nobody else writes there).
// The page of the seal and the squash (pass 0 rows, pass 1 removals) starts at its cursor, past the entries earlier
// steps deleted. Returns how many and the cursor (null: the pass is walked).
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
