import sql from 'sql-template-tag';
import { page, walked, type Group } from '../../../runtime/generations/index.ts';
import { BULK_ON, FOREVER_SQL, headOf } from '../../../versioning/versions/index.ts';
import type { Q } from '../../../foundation/db/index.ts';
import { noted } from '../../../versioning/call-context/index.ts';

// The deciding step, under the project lock and the branch row: of these revisions, those still unprotected (Head, a pin, a
// fork or merge point may have come meanwhile) and below the floor are removed; returns them (oldest first) and the groups
// the sweep walks.
export async function forget(q: Q, branch: number, revs: string[], before: string | null) {
  const { rows } = await q.query(sql`
    with gone as (
      delete from rev r
      where r.branch = ${branch} and r.seq = any(${revs}::bigint[]) and r.pin is null
        and r.seq < coalesce(${before}::bigint, ${FOREVER_SQL})
        and r.seq <> ${headOf(branch)}
        and not exists (select from lineage l where l.ancestor = ${branch} and l.branch <> ${branch} and l.upto = r.seq)
        and not exists (select from merged m where m.source = ${branch} and m.upto = r.seq)
      returning seq
    )
    select seq::text from gone order by seq
  `);
  const removed: string[] = rows.map((r) => r.seq);
  noted('squash', () => ({ branch, removed }));
  const groups: Group[] = (
    await q.query(sql`
      select min(d)::text as lo, x.hi::text as hi, 0 as pass, null as cursor
      from unnest(${removed}::bigint[]) d
      cross join lateral (select min(seq) as hi from rev where branch = ${branch} and seq > d) x
      group by x.hi
      order by x.hi
    `)
  ).rows;
  return { removed, groups };
}

// One sweep chunk of a group: the version before each n of the page goes when no revision of
// the branch lies in [its number, n's). Versions written at lo are not walked: the one before such a version has its own
// revision kept, or was examined when its revision went. The one before a removed version then ends at the next one
// left. The newest version of a row is never removed. Triggers off: nothing here is a change. Returns the cursor (null: done).
export async function sweep(
  q: Q,
  branch: number,
  g: Group,
): Promise<{ n: number; deleted: number; cursor: string[] | null }> {
  const { n, counted } = page(branch, g);
  await q.query(BULK_ON);
  const {
    rows: [r],
  } = await q.query(sql`
    with ${n},
    p as (
      select p.uid, p.seq, n.seq as e
      from n
      cross join lateral (
        select uid, seq from ver p where p.uid = n.uid and p.branch = ${branch} and p.seq < n.seq order by p.seq desc limit 1
      ) p
      where not exists (select from rev r where r.branch = ${branch} and r.seq >= p.seq and r.seq < n.seq)
    ),
    d as (
      delete from ver v using p
      where v.uid = p.uid and v.branch = ${branch} and v.seq = p.seq
      returning p.uid, p.e
    )
    select (select json_agg(d) from d) as d, ${counted}
  `);
  if (r.d) {
    await endAtLargest(q, branch, r.d);
  }

  return { ...walked(r), deleted: r.d?.length ?? 0 };
}

// The predecessor of each removed version ends at the largest end among them.
const endAtLargest = (q: Q, branch: number, d: unknown[]) =>
  q.query(sql`
      update ver v set ended = x.e
      from (
        select uid, prev, max(e) as e
        from (
          select d.uid, d.e, (select max(w.seq) from ver w where w.uid = d.uid and w.branch = ${branch} and w.seq < d.e) as prev
          from json_to_recordset(${JSON.stringify(d)}) d(uid uuid, e bigint)
        ) y
        group by uid, prev
      ) x
      where v.uid = x.uid and v.branch = ${branch} and v.seq = x.prev
    `);
