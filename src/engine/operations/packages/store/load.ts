import sql from 'sql-template-tag';
import { BULK_ON, NOW } from '../../../versioning/versions/index.ts';
import type { Q } from '../../../foundation/db/index.ts';
import { noted } from '../../../versioning/call-context/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';

// Of these uids, those a version in the lineage of `branch` ever held.
export const everInLineage = async (q: Q, uids: string[], branch: number): Promise<string[]> =>
  (
    await q.query(sql`
      select uid from ver
      where uid = any(${uids}::uuid[]) and branch in (select ancestor from lineage where branch = ${branch})
    `)
  ).rows.map((r) => r.uid);

// One piece inserted raw at G (bulk: the step writes no other row). `exact`: both dates as read; else the row's own
// `created` when it has one, and the time of the apply as `updated`.
export type Piece = { tbl: string; rows: object[] };

export async function loadPiece(q: Q, job: Job, { tbl, rows }: Piece, exact: boolean) {
  await q.query(BULK_ON);
  await q.query(sql`
    insert into ver (tbl, uid, seq, branch, id, data, created, updated)
    select ${tbl}, r.uid, ${job.seq}, ${job.branch}, r.id, r.data,
      case
        when ${exact} then r.c
        else coalesce((select o.created from ver o where o.uid = r.uid and o.created is not null limit 1), r.c)
      end,
      case when ${exact} then r.u else ${NOW} end
    from jsonb_to_recordset(${JSON.stringify(rows)}) r(uid uuid, id text, data jsonb, c text, u text)
  `);
  if (!exact) {
    noted('rows', () => ({ branch: job.branch, table: tbl, uids: null, n: rows.length })); // the piece, table-wide
  }
}
