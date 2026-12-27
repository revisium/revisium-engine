import sql from 'sql-template-tag';
import { CHUNK } from '../../../runtime/generations/index.ts';
import { BULK_ON, CATALOG_SQL } from '../../../versioning/versions/index.ts';
import { constant, type Q } from '../../../foundation/db/index.ts';

export async function requestNamesJob(q: Q, project: number, branches: number[]): Promise<boolean> {
  const named = await q.query(sql`
    select from job j
    where j.branch = any(${branches})
      and exists (select from request r where r.result #>> '{}' = j.id::text and r.project = ${project})
  `);
  return Boolean(named.rowCount);
}

export const insertPurge = async (q: Q, root: number, args: object): Promise<string> =>
  String(
    (await q.query(sql`insert into job (branch, kind, args) values (${root}, 'purge', ${args}) returning id`)).rows[0]
      .id,
  );

// Up to CHUNK versions of the branches deleted; returns how many and the uids of the tables whose catalog rows went.
export async function dropVersions(q: Q, branches: number[]): Promise<{ n: number; tables: string[] }> {
  await q.query(BULK_ON);
  return (
    await q.query(sql`
      with d as (
        delete from ver v
        using (select uid, branch, seq from ver where branch = any(${branches}) limit ${constant(CHUNK)}) x
        where v.uid = x.uid and v.branch = x.branch and v.seq = x.seq
        returning v.tbl, v.uid
      )
      select count(*)::int as n, coalesce(array_agg(distinct uid) filter (where tbl = ${CATALOG_SQL}), '{}') as tables
      from d
    `)
  ).rows[0];
}

// The last step: what is left of the branches, their purge job with it; of a project, also the project with its requests.
export async function purged(q: Q, branches: number[], project?: number) {
  await q.query(sql`
    with a as (delete from stale where branch = any(${branches})),
    b as (delete from touch where branch = any(${branches})),
    s as (delete from sealed where branch = any(${branches})),
    c as (delete from continued where branch = any(${branches})),
    m as (delete from merged where branch = any(${branches}) or source = any(${branches})),
    j as (delete from job where branch = any(${branches})),
    r as (delete from rev where branch = any(${branches})),
    l as (delete from lineage where branch = any(${branches}))
    delete from branch where id = any(${branches})
  `);
  if (project === undefined) return;
  await q.query(sql`delete from project where id = ${project}`);
}
