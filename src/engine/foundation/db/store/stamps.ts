import sql from 'sql-template-tag';
import type { Q } from '../types.ts';
import { SCHEMA } from './fragments.ts';

export type Present = { tables: boolean; stamped: boolean };

// `to_jsonb`: a stamp row of format 2 or earlier has no `owner` column.
export type StampRow = { owner?: string; version: number };

// A catalog read, not to_regclass: the lookup cache may not have seen the tables of another `init` yet.
export async function enginePresence(q: Q): Promise<Present> {
  const {
    rows: [has],
  } = await q.query(
    sql`select bool_or(tablename = 'ver') as tables, bool_or(tablename = 'format') as stamped from pg_tables where schemaname = ${SCHEMA}`,
  );
  return has;
}

export async function stampRows(q: Q): Promise<StampRow[]> {
  const { rows } = await q.query(sql`select to_jsonb(f) as f from format f`);
  return rows.map(({ f }) => f);
}

export const stamp = (q: Q, owner: string, version: number) =>
  q.query(
    sql`insert into format (owner, version) values (${owner}, ${version}) on conflict (owner) do update set version = excluded.version`,
  );

export const ownedStep = (q: Q, text: string) => q.query(text);
