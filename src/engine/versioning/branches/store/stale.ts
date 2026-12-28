// What a Draft owes: the tables a failed recompute left stale, owed until a recompute of them switches.
import sql from 'sql-template-tag';
import type { Q } from '../../../foundation/db/index.ts';

export const staleTables = async (q: Q, b: number) =>
  (await q.query(sql`select tbl from stale where branch = ${b}`)).rows as { tbl: string }[];

export const owe = (q: Q, branch: number, tables: string[]) =>
  q.query(sql`insert into stale select ${branch}, unnest(${tables}::uuid[]) on conflict do nothing`);

export const settle = (q: Q, branch: number, tables: string[]) =>
  q.query(sql`delete from stale where branch = ${branch} and tbl = any(${tables}::uuid[])`);
