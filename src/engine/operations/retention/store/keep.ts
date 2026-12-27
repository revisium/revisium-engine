import sql from 'sql-template-tag';
import { headOf } from '../../../versioning/versions/index.ts';
import type { Q } from '../../../foundation/db/index.ts';

// Every revision of the branch with the reasons it is kept, by `policy` and floor `before` (a number or null); none = it
// would go. Rules keep by union (restic); periods in UTC, only those with a revision count; within: from the newest one.
const keeping = (branch: number, policy: string, before: string | null) => sql`
    with r as (
      select seq, at, pin, row_number() over (order by seq desc) as nl, row_number() over (order by seq) as nf,
        max(at) over () as newest
      from rev
      where branch = ${branch}
    ),
    b as (
      select r.seq, k.reason, x.n, date_trunc(k.unit, r.at at time zone 'utc') as period
      from r
      cross join (values ('hourly', 'hour'), ('daily', 'day'), ('weekly', 'week'), ('monthly', 'month'), ('yearly', 'year')) k(reason, unit)
      cross join lateral (select (${policy}::jsonb ->> ('keep' || initcap(k.reason)))::int as n) x
      where x.n is not null
    ),
    why as (
      select seq, 'head' as reason from r where seq = ${headOf(branch)}
      union all select seq, 'pin:' || pin from r where pin is not null
      union all select upto, 'fork:' || f.name from lineage l join branch f on f.id = l.branch where l.ancestor = ${branch} and l.branch <> ${branch}
      union all select upto, 'merge:' || t.name from merged m join branch t on t.id = m.branch where m.source = ${branch}
      union all select seq, 'after' from r where seq >= ${before}::bigint
      union all select seq, 'last' from r where nl <= (${policy}::jsonb ->> 'keepLast')::int
      union all select seq, 'first' from r where nf <= (${policy}::jsonb ->> 'keepFirst')::int
      union all select seq, 'within' from r where at > newest - (${policy}::jsonb ->> 'keepWithin')::interval
      union all
      select seq, reason
      from (
        select seq, reason, n, row_number() over (partition by reason, period order by seq desc) as i,
          dense_rank() over (partition by reason order by period desc) as d
        from b
      ) x
      where i = 1 and d <= n
    )
    select r.seq::text as rev, r.at, coalesce(array_agg(w.reason order by w.reason) filter (where w.reason is not null), '{}') as keep
    from r
    left join why w on w.seq = r.seq
    group by r.seq, r.at
    order by r.seq`;

export const keep = async (
  q: Q,
  branch: number,
  policy: object,
  before: string | null,
): Promise<{ rev: string; at: Date; keep: string[] }[]> =>
  (await q.query(keeping(branch, JSON.stringify(policy), before))).rows;
