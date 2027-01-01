import sql from 'sql-template-tag';
import type { Q } from '../../../foundation/db/index.ts';

// The call's project, its request id and its identity.
export type Claimed = { project?: number; request?: string; key?: string };

export type StoredRequest = { op: string; result: unknown };

export async function insertRequest(q: Q, k: Claimed): Promise<boolean> {
  const { rowCount } = await q.query(
    sql`insert into request (project, id, op) values (${k.project}, ${k.request}, ${k.key}) on conflict do nothing`,
  );
  return Boolean(rowCount);
}

// A fresh statement, so it reads the row of the attempt that won.
export async function storedRequest(q: Q, k: Claimed): Promise<StoredRequest> {
  const {
    rows: [r],
  } = await q.query(sql`select op, result from request where project = ${k.project} and id = ${k.request}`);
  return r;
}

export const storeResult = (q: Q, k: Claimed, out: unknown) =>
  q.query(
    sql`update request set result = ${JSON.stringify(out ?? null)} where project = ${k.project} and id = ${k.request}`,
  );

export const forgetRequests = (q: Q, project: number, before: string) =>
  q.query(sql`delete from request where project = ${project} and at < ${before}`);
