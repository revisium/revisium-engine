import sql from 'sql-template-tag';
import type { Q } from '../../plugins/authoring.ts';

// How many records one step of the cut deletes at most, of each kind.
const PAGE = 10_000;

// '<n>d', '<n>h', '<n>m' or '<n>s'; null: forever.
export type Keep = { events: string | null; edits: string | null };

// Done: fewer than a page of each deleted.
export async function cutStep(q: Q, keep: Keep): Promise<boolean> {
  const { rows } = await q.query(sql`
    with ${editsCut(keep)},
    events as (
      delete from audit_event
      where id in (select id from audit_event where at < now() - ${keep.events}::interval order by at limit ${PAGE})
      returning id
    ),
    days as (delete from audit_digest where day < (now() at time zone 'utc' - ${keep.events}::interval)::date)
    select (select count(*) from gone) < ${PAGE} and (select count(*) from events) < ${PAGE} as done
  `);
  return rows[0].done;
}

// `gone`: the oldest edits out of their window (a purged project's at once), folded into the daily digests, a purged
// project's dropped.
function editsCut(keep: Keep) {
  return sql`
    windows as (
      select id as project, ${keep.edits}::interval as edits from project
      union all
      select project, interval '0s' from audit_event where op = 'purgeProject'
    ),
    old as (
      select o.id
      from windows w
      cross join lateral (
        select e.id from audit_edit e where e.project = w.project and e.at < now() - w.edits order by e.at limit ${PAGE}
      ) o
      limit ${PAGE}
    ),
    gone as (delete from audit_edit where id in (select id from old) returning *),
    folded as (
      insert into audit_digest (project, branch, actor, tbl, day, calls, rows)
      select project, branch, coalesce(actor, 0), tbl, (at at time zone 'utc')::date, count(*), sum(n)
      from gone
      where project in (select id from project)
      group by 1, 2, 3, 4, 5
      on conflict (project, branch, actor, tbl, day) do update
        set calls = audit_digest.calls + excluded.calls, rows = audit_digest.rows + excluded.rows
    )`;
}

export async function storeWindows(q: Q, keep: Partial<Keep>): Promise<void> {
  await q.query(sql`
    insert into audit_keep (setting, value) select key, value from jsonb_each_text(${JSON.stringify(keep)}::jsonb)
    on conflict (setting) do update set value = excluded.value
  `);
}

export async function storedWindows(q: Q): Promise<Partial<Keep>> {
  const { rows } = await q.query(sql`select setting, value from audit_keep`);
  return Object.fromEntries(rows.map((r) => [r.setting, r.value]));
}
