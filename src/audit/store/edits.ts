// Who wrote a row, who changed a point's rows (`editors`), and how long the journal is kept.
import sql, { type Sql } from 'sql-template-tag';
import { CATALOG, type Point, type Q } from '../../plugins/authoring.ts';
import { byOf, isoOf, type By } from './journal.ts';
import type { Dated } from './reads.ts';

// How many records one step of the cut deletes at most, and how many changed rows `editors` joins.
export const PAGE = 10_000;
export type Writer = { by: By; op: string; recordedAt: string; job?: string };
export type Revision = { rev: string; by: By; message?: string; partial: boolean };
// The writer of a row and the revision that shows it (none in a Draft); in a history, each version's.
export type Blame = { writer?: Writer; revision?: Revision };
export type Editors = { items: { by: By; rows: number }[]; more?: true };
// How long events and edits are kept: '<n>d', '<n>h', '<n>m' or '<n>s'; null: forever.
export type Keep = { events: string | null; edits: string | null };

// `l`: the branches the point sees and its project.
const lineage = (p: Point) => sql`
  l as (select array_agg(ancestor) as branches, (select project from branch where id = ${p.branch}) as project
    from lineage where branch = ${p.branch})`;
// The `columns` of the writer of version `x` (its uid, tbl, at, branch and whether it is a removal) among the branches
// the point sees: the edit that stamped its `updatedAt` (a removal's: the removal at or after it); the version's own
// branch first, an edit of the row before a table-wide one, the later first.
const stamped = (columns: Sql) => sql`
  select ${columns}
  from audit_edit w, l
  where w.project = l.project and w.at >= x.at and w.at < case when x.removed then 'infinity' else x.at + '1 ms' end
    and w.branch = any(l.branches) and (w.op = 'remove') = x.removed and w.op <> 'rename'
    and (w.uids @> array[x.uid] or (w.uids is null and w.tbl = x.tbl))
  order by (w.branch = x.branch) desc, (w.uids is null), w.id desc
  limit 1`;

export const edits = (q: Q, p?: Point) => ({
  // For each version of table `tbl` (in order): its writer, and its revision with the commit's event (none: `by`
  // 'unknown').
  async writers(tbl: string, versions: (Omit<Dated, 'id'> & { kind?: string })[]): Promise<Blame[]> {
    const { rows } = await q.query(sql`
      with ${lineage(p!)}
      select jsonb_strip_nulls(jsonb_build_object(
        'writer', (${stamped(sql`jsonb_build_object('by', ${byOf(sql`w.actor`)}, 'op', w.op, 'recordedAt', ${isoOf(sql`w.at`)}, 'job', w.job::text)`)}),
        'revision', (
          select jsonb_build_object('rev', r.seq::text, 'by', ${byOf(sql`e.actor`)}, 'message', r.message,
            'partial', coalesce(e.detail ? 'partial', false))
          from rev r
          left join audit_event e on e.project = (select project from l) and e.rev = r.seq
            and e.op in ('commit', 'publishChangeSet')
          where r.seq = x.rev
        )
      )) as shown
      from rows from (jsonb_to_recordset(${JSON.stringify(versions.map((v) => ({ ...v, tbl, removed: v.kind === 'removed' })))}::jsonb)
        as (uid uuid, tbl uuid, "updatedAt" timestamptz, branch int, rev bigint, removed boolean))
        with ordinality as x(uid, tbl, at, branch, rev, removed, i)
      order by x.i
    `);
    return rows.map((r) => r.shown);
  },
  // The rows that differ at the point from the revision before it (a Draft: from Head) and were stamped anew (a
  // migration keeps a row's `updatedAt`: a row it only rewrote is not counted), each by its writer (a removed
  // row: by its removal since that revision; none: 'unknown'), counted per actor, most rows first; of the first PAGE
  // rows (`more`: there are others).
  async editors(): Promise<Editors> {
    const { rows } = await q.query(sql`
      with ${lineage(p!)},
      before as (
        select coalesce(max(r.seq), 0) as seq, coalesce(max(r.at), '-infinity') as at
        from rev r join lineage a on a.ancestor = r.branch and r.seq <= a.upto
        where a.branch = ${p!.branch} and r.seq < ${p!.rev}
      ),
      changed as (
        select t.uid, t.tbl, t.branch, t.id is null as removed,
          case when t.id is null then (select at from before) else t.updated::timestamptz end as at
        from ver t
        left join lateral (
          select * from ver f where f.uid = t.uid and visible(f.uid, f.seq, ${p!.branch}, (select seq from before))
        ) f on true
        where t.branch = ${p!.branch} and t.seq > (select seq from before) and t.seq <= ${p!.rev} and t.tbl <> ${CATALOG}
          and visible(t.uid, t.seq, ${p!.branch}, ${p!.rev}) and (f.id, f.data) is distinct from (t.id, t.data)
          and (f.id is distinct from t.id or f.updated is distinct from t.updated)
        limit ${PAGE + 1}
      )
      select ${byOf(sql`w.actor`)} as by, count(*)::int as rows, (select count(*) from changed) > ${PAGE} as more
      from (select * from changed limit ${PAGE}) x
      left join lateral (${stamped(sql`w.actor`)}) w on true
      group by w.actor
      order by rows desc, w.actor
    `);
    const items = rows.map(({ by, rows }) => ({ by, rows }));
    return rows[0]?.more ? { items, more: true } : { items };
  },
  // One step of the cut: the oldest edits out of their window, folded into the daily digests (a purged project's are
  // dropped), and the oldest events out of theirs, with the digests of the days they leave. Done: fewer than a page of
  // each deleted.
  async cut(keep: Keep): Promise<boolean> {
    const { rows } = await q.query(sql`
      with windows as (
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
      ),
      events as (
        delete from audit_event
        where id in (select id from audit_event where at < now() - ${keep.events}::interval order by at limit ${PAGE})
        returning id
      ),
      days as (delete from audit_digest where day < (now() at time zone 'utc' - ${keep.events}::interval)::date)
      select (select count(*) from gone) < ${PAGE} and (select count(*) from events) < ${PAGE} as done
    `);
    return rows[0].done;
  },
  // The windows given (`keep`), stored.
  setWindows: (keep: Partial<Keep>) =>
    q.query(sql`
      insert into audit_keep (setting, value) select key, value from jsonb_each_text(${JSON.stringify(keep)}::jsonb)
      on conflict (setting) do update set value = excluded.value
    `),
  // The windows: the stored ones, else `fallback`'s.
  async windows(fallback: Keep): Promise<Keep> {
    const { rows } = await q.query(sql`select setting, value from audit_keep`);
    return { ...fallback, ...Object.fromEntries(rows.map((r) => [r.setting, r.value])) };
  },
});
export type Edits = ReturnType<typeof edits>;
