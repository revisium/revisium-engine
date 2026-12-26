import sql from 'sql-template-tag';
import type { Q } from '../../plugins/authoring.ts';

// The actor's id dropped, so every record of it reads `erased`; how many records it has.
export async function eraseActor(q: Q, id: string): Promise<number> {
  const { rows } = await q.query(sql`
    with gone as (update audit_actor set ext = null where ext = ${id} returning n)
    select (select count(*) from audit_event where actor in (select n from gone))::int
      + (select count(*) from audit_edit where actor in (select n from gone))::int as records
  `);
  return rows[0].records;
}
