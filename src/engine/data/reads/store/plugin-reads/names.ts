import sql from 'sql-template-tag';
import type { Point, Q } from '../../../../foundation/db/index.ts';
import type { Reads } from '../../../../runtime/plugin-host/index.ts';
import { rowsByUid, uidAmong } from '../../../../versioning/versions/index.ts';
import { run } from '../run.ts';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Another value is never a row's uid.
const uuidsOf = (xs: string[]) => xs.filter((x) => UUID.test(x));

export const nameReads = (q: Q, p: Point): Pick<Reads, 'absent' | 'lastNames' | 'names'> => ({
  absent: async (tbl: string | undefined, uids: string[]): Promise<string[]> => {
    const ok = uuidsOf(uids),
      live = new Set((await rowsByUid(q, p, ok)).filter((r) => r.id !== null && r.tbl === tbl).map((r) => r.uid));
    return uids.filter((u) => !live.has(u));
  },
  lastNames: async (uids: string[]): Promise<{ uid: string; id: string }[]> =>
    run(
      q,
      sql`
        select distinct on (v.uid) v.uid, v.id from ver v
        where ${uidAmong('v', uuidsOf(uids))} and v.id is not null
          and v.branch in (select id from branch where project = (select project from branch where id = ${p.branch}))
        order by v.uid, v.seq desc
      `,
    ),
  names: async (uids: string[]): Promise<{ uid: string; id: string }[]> =>
    (await rowsByUid(q, p, uuidsOf(uids))).filter((r) => r.id !== null).map((r) => ({ uid: r.uid, id: r.id! })),
});
