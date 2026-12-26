// The Draft's migration: taken (refused when held: no row), held with its tables (a merge's: as given), dropped by a
// partial revert; whether the Draft holds one or any version (an import's admission).
import sql from 'sql-template-tag';
import type { Point, Q } from '../../../foundation/db/index.ts';

export const takeMigration = (q: Q, branch: number) =>
  q.query(sql`update branch set migrated = true where id = ${branch} and not migrated`);

export const holdMigration = (q: Q, branch: number, joins: boolean, tables: string[]) =>
  q.query(sql`
    update branch
    set migrated_tables = case
        when ${joins} and migrated then array(select distinct unnest(migrated_tables || ${tables}::uuid[]))
        else ${tables}::uuid[]
      end,
      migrated = true
    where id = ${branch}
  `);

export const setMigratedTables = (q: Q, branch: number, uids: string[]) =>
  q.query(sql`update branch set migrated_tables = ${uids} where id = ${branch}`);

export const dropMigration = (q: Q, branch: number) =>
  q.query(sql`update branch set migrated = false where id = ${branch}`);

export const draftEdited = async (q: Q, p: Point): Promise<boolean> =>
  (
    await q.query(sql`
      select migrated or exists (select from ver where branch = ${p.branch} and seq = ${p.rev}) as edited
      from branch
      where id = ${p.branch}
    `)
  ).rows[0].edited;
