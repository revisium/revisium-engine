// The SQL of partial commit and revert (../partial.ts): the versions written at the Draft number D, the next free
// revision number, and the moves of selected ones.
import sql from 'sql-template-tag';
import { unmerged, wrote } from '../../../versioning/versions/store/versions.ts';
import { INSERT_VERSION, continues, keptUpdated } from '../../../versioning/versions/store/fragments.ts';
import { constant } from '../../../foundation/db/store/fragments.ts';
import type { Point, Q } from '../../../foundation/db/store.ts';

const STEP = 4294967296; // = the increment of `seq`: every Draft number has this much room below it

// These uids (`array(...)`: through the primary key, whatever the statistics say).
const byUid = (uids: string[]) => sql`uid = any(array(select unnest(${uids}::uuid[])))`;
export const writtenAt = async (q: Q, p: Point): Promise<{ uid: string; tbl: string; id: string | null }[]> =>
  (await q.query(sql`select uid, tbl, id from ver where branch = ${p.branch} and seq = ${p.rev}`)).rows;
// Commit: `moving` move from D to R (keeping their tokens); each field row gets a merged version at R (the seal ends what they supersede).
export async function publish(
  q: Q,
  d: Point,
  r: string,
  moving: string[],
  fields: { tbl: string; uid: string; id: string; data: string; note: string }[],
) {
  await q.query(sql`update ver set seq = ${r} where branch = ${d.branch} and seq = ${d.rev} and ${byUid(moving)}`);
  await q.query(continues(r, d.branch, d.rev)); // moved, not changed: their tokens stay
  for (const x of fields) {
    const data = sql`${x.data}::jsonb`;
    await q.query(sql`
      ${INSERT_VERSION}
      select ${x.tbl}::uuid, ${x.uid}::uuid, ${r}::bigint, ${d.branch}::int, ${x.id}::text, ${data}, ${x.note}::jsonb, d.created,
        ${keptUpdated(x.uid, x.id, data, d.branch, sql`d.updated`)}
      from ver d
      where d.uid = ${x.uid} and d.branch = ${d.branch} and d.seq = ${d.rev}
    `);
  }
}
// Revert: `gone` leave D; each field row gets its merged data at D.
export async function unpublish(q: Q, d: Point, gone: string[], fields: { uid: string; data: string; note: string }[]) {
  wrote(q);
  await q.query(sql`delete from ver where branch = ${d.branch} and seq = ${d.rev} and ${byUid(gone)}`);
  for (const x of fields)
    await q.query(sql`
      update ver
      set data = ${x.data}, note = ${x.note}, updated = ${keptUpdated(x.uid, sql`ver.id`, sql`${x.data}::jsonb`, d.branch, sql`ver.updated`)}
      where uid = ${x.uid} and branch = ${d.branch} and seq = ${d.rev}
    `);
}
// The next free number in D's own block (a full revert leaves D - 1: still that block).
export const nextRev = async (q: Q, branch: number): Promise<string> =>
  (
    await q.query(
      sql`select greatest(head, (draft - 1) / ${constant(STEP)} * ${constant(STEP)}) + 1 as r from branch where id = ${branch}`,
    )
  ).rows[0].r;
export const unmerge = (q: Q, branch: number) => q.query(unmerged(branch));
