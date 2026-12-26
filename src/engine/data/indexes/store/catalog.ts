import sql from 'sql-template-tag';
import type { Point, Q, Scope } from '../../../foundation/db/store.ts';
import { CATALOG } from '../../../versioning/versions/store/versions.ts';

export type NamedTable = { uid: string; schema: object; branch: number; seq: string };

// `ensureIndex` names a table outside any read point: this is the one lookup by name across every branch.
export async function tablesNamed(q: Q, s: Scope, name: string): Promise<NamedTable[]> {
  const { rows } = await q.query(sql`
    select distinct on (uid) uid, data -> 'schema' as schema, branch, seq
    from ver
    where tbl = ${CATALOG} and id = ${name} and data is not null
      and branch in (select id from branch where project = ${s.project} and deleted is null)
    order by uid, seq desc
  `);
  return rows;
}

export async function tablesWrittenInDraft(q: Q, p: Point): Promise<string[]> {
  const { rows } = await q.query(
    sql`select uid from ver where branch = ${p.branch} and seq = ${p.rev} and tbl = ${CATALOG}`,
  );
  return rows.map((row) => row.uid);
}
