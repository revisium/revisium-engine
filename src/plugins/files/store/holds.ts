// The files plugin's store (store/schema.sql): holds of file keys by project, staged by an import's job until its switch,
// and the keys no project holds any more. The only place of this plugin that runs SQL.
import sql, { type Sql } from 'sql-template-tag';
import { EngineError } from '../../../engine/foundation/types/types.ts';
import type { Point, Q } from '../../authoring.ts';

export type Hold = { key: string; mine: boolean; info: any };
export type Usage = { project: string; files: number; bytes: number };

// File keys, one lock each in key order (lock class 21: a hold, a release), so holders never wait on each other in a cycle.
const lockKeys = (q: Q, keys: string[]) =>
  q.query(sql`
    select count(pg_advisory_xact_lock(21, hashtext(k)))
    from (select distinct unnest(${keys}::text[]) as k order by 1) x
  `);

// Over client `q`; at point `p` (a hook's), the holds of the reader's project.
export const holds = (q: Q, p?: Point) => {
  const project = sql`(select project from branch where id = ${p?.branch ?? null})`;
  // Releases the holds `mine`: every key locked in order, then a key no other hold has is freed (a purge in between kept
  // it for a job: the job's cleanup frees it now).
  const release = async (mine: Sql) => {
    const keys = (await q.query(sql`select distinct key from files_held where ${mine}`)).rows.map((r) => r.key);
    await lockKeys(q, keys);
    await q.query(sql`
      with h as (delete from files_held where ${mine} returning key)
      insert into files_freed
      select distinct key from h where not exists (select from files_held o where o.key = h.key and (${mine}) is not true)
      on conflict do nothing
    `);
  };
  return {
    // Holds of these keys: the promoted ones of any project (`mine`: this one's), and those job `job` staged. Every key is
    // locked first, in key order, as a release takes them.
    held: async (keys: string[], job?: string): Promise<Hold[]> =>
      (await lockKeys(q, keys),
      await q.query(sql`
        select key, info, project = ${project} as mine
        from files_held
        where key = any(${keys}) and (job is null or job = ${job ?? null})
      `)).rows,
    // This project's holds, staged by job `job` when given (its info replaced when held already; a key given twice: once).
    // A freed key takes no new hold until the host forgets it (its bytes may be half deleted).
    hold: async (held: { key: string; info: unknown }[], job?: string) => {
      const freed = (await q.query(sql`select key from files_freed where key = any(${held.map((h) => h.key)})`)).rows;
      if (freed.length)
        throw new EngineError('exists', `files being deleted by the host: ${freed.map((f) => f.key).join(', ')}`);
      await q.query(sql`
        insert into files_held
        select distinct on (x.key) x.key, ${project}, ${job ?? null}, x.info
        from jsonb_to_recordset(${JSON.stringify(held)}) x(key text, info jsonb)
        on conflict (key, project, coalesce(job, 0)) do update set info = excluded.info
      `);
    },
    // Holds staged by job `job` become the project's (a key the project holds already keeps that hold).
    async promote(job: string) {
      await q.query(sql`
        delete from files_held h
        where job = ${job} and exists (select from files_held o where o.key = h.key and o.project = h.project and o.job is null)
      `);
      await q.query(sql`update files_held set job = null where job = ${job}`);
    },
    drop: (job: string) => release(sql`job = ${job}`), // a job's cleanup
    purge: (project: number) => release(sql`project = ${project}`), // a project's purge
    freed: async (): Promise<string[]> =>
      (await q.query(sql`select key from files_freed order by key`)).rows.map((r) => r.key),
    forget: async (keys: string[]) => void (await q.query(sql`delete from files_freed where key = any(${keys})`)),
    // The promoted holds of the projects named (none named: every project), each key once with its `info.size`.
    usage: async (names?: string[]): Promise<Usage[]> =>
      (
        await q.query(sql`
          select p.name as project, count(h.key)::int as files, coalesce(sum((h.info->>'size')::bigint), 0)::float8 as bytes
          from project p left join files_held h on h.project = p.id and h.job is null
          where ${names ? sql`p.name = any(${names})` : sql`true`}
          group by p.name
          order by p.name
        `)
      ).rows,
  };
};
export type Holds = ReturnType<typeof holds>;
