import sql, { type Sql } from 'sql-template-tag';
import type { Point, Q } from '../../../contract.ts';

export type Hold = { key: string; mine: boolean; info: any };

export type Usage = { project: string; files: number; bytes: number };

export type NewHold = { key: string; info: unknown };

// One advisory lock per key in key order (class 21: a hold, a release), so holders never wait on each other in a cycle.
async function lockKeys(q: Q, keys: string[]): Promise<void> {
  await q.query(sql`
    select count(pg_advisory_xact_lock(21, hashtext(k)))
    from (select distinct unnest(${keys}::text[]) as k order by 1) x
  `);
}

function projectAt(p?: Point): Sql {
  return sql`(select project from branch where id = ${p?.branch ?? null})`;
}

export async function heldKeys(q: Q, p: Point | undefined, keys: string[], job?: string): Promise<Hold[]> {
  await lockKeys(q, keys);
  const { rows } = await q.query(sql`
    select key, info, project = ${projectAt(p)} as mine
    from files_held
    where key = any(${keys}) and (job is null or job = ${job ?? null})
  `);
  return rows;
}

export async function insertHolds(q: Q, p: Point | undefined, held: NewHold[], job?: string): Promise<void> {
  await q.query(sql`
    insert into files_held
    select distinct on (x.key) x.key, ${projectAt(p)}, ${job ?? null}, x.info
    from jsonb_to_recordset(${JSON.stringify(held)}) x(key text, info jsonb)
    on conflict (key, project, coalesce(job, 0)) do update set info = excluded.info
  `);
}

export async function promoteHolds(q: Q, job: string): Promise<void> {
  await q.query(sql`
    delete from files_held h
    where job = ${job} and exists (select from files_held o where o.key = h.key and o.project = h.project and o.job is null)
  `);
  await q.query(sql`update files_held set job = null where job = ${job}`);
}

export function releaseJobHolds(q: Q, job: string): Promise<void> {
  return releaseHolds(q, sql`job = ${job}`);
}

export function releaseProjectHolds(q: Q, project: number): Promise<void> {
  return releaseHolds(q, sql`project = ${project}`);
}

// A purge in between may have kept a key for a job: the job's cleanup frees it now.
async function releaseHolds(q: Q, mine: Sql): Promise<void> {
  const keys = (await q.query(sql`select distinct key from files_held where ${mine}`)).rows.map((r) => r.key);
  await lockKeys(q, keys);
  await q.query(sql`
    with h as (delete from files_held where ${mine} returning key)
    insert into files_freed
    select distinct key from h where not exists (select from files_held o where o.key = h.key and (${mine}) is not true)
    on conflict do nothing
  `);
}

export async function usageOf(q: Q, names?: string[]): Promise<Usage[]> {
  const { rows } = await q.query(sql`
    select p.name as project, count(h.key)::int as files, coalesce(sum((h.info->>'size')::bigint), 0)::float8 as bytes
    from project p left join files_held h on h.project = p.id and h.job is null
    where ${names ? sql`p.name = any(${names})` : sql`true`}
    group by p.name
    order by p.name
  `);
  return rows;
}
