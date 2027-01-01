import sql from 'sql-template-tag';
import type { Q } from '../../../contract.ts';

export async function freedAmong(q: Q, keys: string[]): Promise<string[]> {
  const { rows } = await q.query(sql`select key from files_freed where key = any(${keys})`);
  return rows.map((r) => r.key);
}

export async function freedKeys(q: Q): Promise<string[]> {
  const { rows } = await q.query(sql`select key from files_freed order by key`);
  return rows.map((r) => r.key);
}

export async function forgetFreedKeys(q: Q, keys: string[]): Promise<void> {
  await q.query(sql`delete from files_freed where key = any(${keys})`);
}
