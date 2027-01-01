import sql, { type Sql } from 'sql-template-tag';
import type { Point, Q } from '../../../contract.ts';
import type { FileInfo } from '../file/file-document.ts';
import type { Receipt } from '../file/receipt.ts';

export type Hold = { key: string; mine: boolean; receipt: FileInfo };

export type ProjectUsage = { project: string; files: number; bytes: number };

export class HeldKeys {
  constructor(
    private readonly q: Q,
    private readonly point?: Point,
  ) {}

  async lockedAmong(keys: string[], job?: string): Promise<Hold[]> {
    await this.lock(keys);
    const { rows } = await this.q.query(sql`
      select key, info as receipt, project = ${this.project()} as mine
      from files_held
      where key = any(${keys}) and (job is null or job = ${job ?? null})
    `);
    return rows;
  }

  async hold(receipts: Receipt[], job?: string): Promise<void> {
    const held = receipts.map((receipt) => ({ key: receipt.fileId, info: receipt.members }));

    await this.q.query(sql`
      insert into files_held
      select distinct on (x.key) x.key, ${this.project()}, ${job ?? null}, x.info
      from jsonb_to_recordset(${JSON.stringify(held)}) x(key text, info jsonb)
      on conflict (key, project, coalesce(job, 0)) do update set info = excluded.info
    `);
  }

  async promote(job: string): Promise<void> {
    await this.q.query(sql`
      delete from files_held h
      where job = ${job} and exists (select from files_held o where o.key = h.key and o.project = h.project and o.job is null)
    `);
    await this.q.query(sql`update files_held set job = null where job = ${job}`);
  }

  releaseJob(job: string): Promise<void> {
    return this.release(sql`job = ${job}`);
  }

  releaseProject(project: number): Promise<void> {
    return this.release(sql`project = ${project}`);
  }

  async usage(names?: string[]): Promise<ProjectUsage[]> {
    const { rows } = await this.q.query(sql`
      select p.name as project, count(h.key)::int as files, coalesce(sum((h.info->>'size')::bigint), 0)::float8 as bytes
      from project p left join files_held h on h.project = p.id and h.job is null
      where ${names ? sql`p.name = any(${names})` : sql`true`}
      group by p.name
      order by p.name
    `);
    return rows;
  }

  // One advisory lock per key in key order (class 21: a hold, a release), so holders never wait on each other in a cycle.
  private async lock(keys: string[]): Promise<void> {
    await this.q.query(sql`
      select count(pg_advisory_xact_lock(21, hashtext(k)))
      from (select distinct unnest(${keys}::text[]) as k order by 1) x
    `);
  }

  private project(): Sql {
    return sql`(select project from branch where id = ${this.point?.branch ?? null})`;
  }

  // A purge in between may have kept a key for a job: the job's cleanup frees it now.
  private async release(mine: Sql): Promise<void> {
    const keys = (await this.q.query(sql`select distinct key from files_held where ${mine}`)).rows.map((r) => r.key);
    await this.lock(keys);
    await this.q.query(sql`
      with h as (delete from files_held where ${mine} returning key)
      insert into files_freed
      select distinct key from h where not exists (select from files_held o where o.key = h.key and (${mine}) is not true)
      on conflict do nothing
    `);
  }
}
