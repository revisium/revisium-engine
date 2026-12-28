import sql from 'sql-template-tag';
import type { Q } from '../types.ts';

export async function backendOf(q: Q): Promise<number> {
  const { rows } = await q.query(sql`select pg_backend_pid() as pid`);
  return rows[0].pid;
}

// A cancel that reaches the backend between statements is ignored by the server.
export async function cancelStatement(q: Q, pid: number): Promise<void> {
  await q.query(sql`select pg_cancel_backend(${pid})`);
}
