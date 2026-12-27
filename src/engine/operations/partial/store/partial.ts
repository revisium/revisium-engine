import sql from 'sql-template-tag';
import { continues, INSERT_VERSION, keptUpdated, unmerged, wrote } from '../../../versioning/versions/index.ts';
import { constant, type Point, type Q } from '../../../foundation/db/index.ts';

const STEP = 4294967296; // = the increment of `seq`: every Draft number has this much room below it

// What a selection writes: the uids of its whole versions, and the rows built from fields with their data and note as
// JSON text.
export type Writes = {
  whole: string[];
  fields: { tbl: string; uid: string; id: string; data: string; note: string }[];
};

// These uids (`array(...)`: through the primary key, whatever the statistics say).
const byUid = (uids: string[]) => sql`uid = any(array(select unnest(${uids}::uuid[])))`;

export const writtenAt = async (q: Q, p: Point): Promise<{ uid: string; tbl: string; id: string | null }[]> =>
  (await q.query(sql`select uid, tbl, id from ver where branch = ${p.branch} and seq = ${p.rev}`)).rows;

// Commit: the whole versions move from D to R, keeping their tokens; each field row gets a version at R (the seal ends
// what they supersede).
export async function publish(q: Q, d: Point, r: string, w: Writes) {
  await q.query(sql`update ver set seq = ${r} where branch = ${d.branch} and seq = ${d.rev} and ${byUid(w.whole)}`);
  await q.query(continues(r, d.branch, d.rev));
  for (const x of w.fields) {
    const data = sql`${x.data}::jsonb`;
    await q.query(sql`
      ${INSERT_VERSION}
      select ${x.tbl}::uuid, ${x.uid}::uuid, ${r}::bigint, ${d.branch}::int, ${x.id}::text, ${data}, ${x.note}::jsonb, d.created,
        ${keptUpdated({ uid: x.uid, id: x.id, data }, d.branch, sql`d.updated`)}
      from ver d
      where d.uid = ${x.uid} and d.branch = ${d.branch} and d.seq = ${d.rev}
    `);
  }
}

// Revert: the whole versions leave D; each field row gets its data at D.
export async function unpublish(q: Q, d: Point, w: Writes) {
  wrote(q);
  await q.query(sql`delete from ver where branch = ${d.branch} and seq = ${d.rev} and ${byUid(w.whole)}`);
  for (const x of w.fields) {
    await q.query(sql`
      update ver
      set data = ${x.data}, note = ${x.note}, updated = ${keptUpdated({ uid: x.uid, id: sql`ver.id`, data: sql`${x.data}::jsonb` }, d.branch, sql`ver.updated`)}
      where uid = ${x.uid} and branch = ${d.branch} and seq = ${d.rev}
    `);
  }
}

// The next free number in D's own block (a full revert leaves D - 1: still that block).
export const nextRev = async (q: Q, branch: number): Promise<string> =>
  (
    await q.query(
      sql`select greatest(head, (draft - 1) / ${constant(STEP)} * ${constant(STEP)}) + 1 as r from branch where id = ${branch}`,
    )
  ).rows[0].r;

export const unmerge = (q: Q, branch: number) => q.query(unmerged(branch));
