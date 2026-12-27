import sql from 'sql-template-tag';
import { page, walked, type Group } from '../../../runtime/generations/index.ts';
import type { Q } from '../../../foundation/db/index.ts';

// The seal: the branch's versions not sealed yet, (sealed, head], as one group; one chunk of it, where each version
// of the page ends the one before it on the branch (`ended`; found by uid on the primary key, whatever the statistics say:
// the page is joined as a function's rows, whose fixed estimate keeps a nested loop of key probes; an array of the page's
// uids in the probe's index condition was sorted again for every probe, ~170 ms a chunk of rows without predecessors);
// the mark moved once the group is walked.
export const unsealed = async (q: Q, branch: number): Promise<Group> =>
  (
    await q.query(sql`
      select coalesce(s.upto, 0)::text as lo, b.head::text as hi, 0 as pass, null as cursor
      from branch b
      left join sealed s on s.branch = b.id
      where b.id = ${branch}
    `)
  ).rows[0];

export async function sealChunk(q: Q, branch: number, g: Group): Promise<{ n: number; cursor: string[] | null }> {
  const { n, counted } = page(branch, g);
  const {
    rows: [r],
  } = await q.query(sql`
    with ${n},
    p as (
      select n.uid, n.seq as e, (select max(w.seq) from ver w where w.uid = n.uid and w.branch + 0 = ${branch} and w.seq < n.seq) as prev
      from n
    ),
    u as (
      update ver v set ended = x.e
      from json_to_recordset((select json_agg(p) from p)) x(uid uuid, prev bigint, e bigint)
      where v.uid = x.uid and v.branch = ${branch} and v.seq = x.prev and v.ended is null
    )
    select ${counted}
  `);
  return walked(r);
}

export const sealedUpTo = (q: Q, branch: number, upto: string) =>
  q.query(sql`insert into sealed values (${branch}, ${upto}) on conflict (branch) do update set upto = excluded.upto`);
