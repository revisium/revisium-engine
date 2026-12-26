// History: the versions of a row or of a table along the lineage of a point, read from the version
// log as stored. A version is in a point's history when its branch is in the lineage and its seq is within
// that ancestor's cut (the Draft's versions only when the point is the Draft). A version equal to the one
// before it (a migration rewriting a row it does not change, a no-op put) is not a change and is skipped.
// Cost: by the versions of the row (or the table's catalog row); with `rows`, by the revisions walked.
import {
  EngineError,
  type HistoryEntry,
  type HistoryOptions,
  type LogEntry,
  type Paging,
  type Revision,
  type RevisionInfo,
} from '../../../foundation/types/types.ts';
import { changed } from '../../../foundation/kit/data.ts';
import sql from 'sql-template-tag';
import { CATALOG, FOREVER } from '../../../versioning/versions/store/versions.ts';
import { inCut, lineageJoin, type Reader } from '../../../versioning/versions/store/fragments.ts';
import { point } from '../../../foundation/db/store/tx.ts';
import { revNumber } from '../../../foundation/db/store/fragments.ts';
import type { Point, Q, Scope } from '../../../foundation/db/store.ts';

// The migration steps a table's catalog version holds and the version before it does not.
const steps = (r: { data?: { log?: LogEntry[] }; pdata?: { log?: LogEntry[] } }) =>
  (r.data?.log ?? []).filter((e) => !r.pdata?.log?.some((x) => x.g === e.g));
const after = (o: Paging) => (o.after && /^\d+$/.test(o.after) ? o.after : FOREVER);
// Every version of row `uid` in the lineage of point `p` with the one before it, labelled with the first revision of its
// branch at or after its number (a squash leaves a change written in a removed revision to the kept one that first
// shows it; else the label is its own number); the changes labelled before `before`. CTEs `l` (the cut), `t`, `c`.
const versions = (p: Point, uid: string, before: string) => sql`
  l as (select ancestor, least(upto, ${p.rev}::bigint) as upto from lineage where branch = ${p.branch}),
  t as (
    select v.seq, v.branch, v.id, v.data, v.note, lead(v.id) over w as pid, lead(v.data) over w as pdata, lead(v.note) over w as pnote
    from ver v
    join l on l.ancestor = v.branch and v.seq <= l.upto
    where v.uid = ${uid}
    window w as (order by v.seq desc)
  ),
  c as (
    select t.*, x.label
    from t
    cross join lateral (select coalesce(min(r.seq), t.seq) as label from rev r where r.branch = t.branch and r.seq >= t.seq) x
    where (id is distinct from pid or data is distinct from pdata or note is distinct from pnote) and x.label < ${before}::bigint
  )`;

// The uid that last held `id` in table `tbl` along the lineage (the row as it is at the point, or as it was before removal).
async function uidOf(q: Q, p: Point, tbl: string, id: string) {
  const { rows } = await q.query(sql`
    select v.uid
    from ver v
    ${lineageJoin('v', { branch: p.branch, rev: sql`${p.rev}::bigint` })}
    where v.tbl = ${tbl} and v.id = ${id}
    order by v.seq desc
    limit 1
  `);
  if (!rows[0]) throw new EngineError('not_found', `no such ${tbl === CATALOG ? 'table' : 'row'}: ${id}`);
  return rows[0].uid as string;
}

// Up to `limit` entries newest first (a caller reads one more to know of a next page).
export async function history(
  q: Q,
  p: Point,
  table: string,
  limit: number,
  o: HistoryOptions = {},
): Promise<HistoryEntry[]> {
  const id = o.id;
  const tbl = await uidOf(q, p, CATALOG, table);
  const uid = id === undefined ? tbl : await uidOf(q, p, tbl, id);
  const withRows = id === undefined && !!o.rowCounts;
  const before = after(o);
  // Points: revisions of the lineage (and the Draft itself) with the table's change if any, or the changes alone.
  const points = withRows
    ? sql`
        select x.*, c.id, c.pid, c.data, c.pdata, c.seq is not null as own
        from (
          select r.seq, r.branch, r.at from rev r join l on l.ancestor = r.branch and r.seq <= l.upto and r.seq < ${before}::bigint
          union all
          select ${p.rev}::bigint, ${p.branch}::int, null::timestamptz
          where ${p.rev}::bigint < ${before}::bigint and not exists (select from rev where seq = ${p.rev}::bigint)
        ) x
        left join c on c.label = x.seq`
    : sql`
        select c.label as seq, r.branch, r.at, c.id, c.pid, c.data, c.pdata, true as own
        from c
        left join rev r on r.seq = c.label`;
  const { rows } = await q.query(sql`
    with ${versions(p, uid, before)},
    p as (${points})
    select p.seq::text as rev, b.name as branch, p.at, p.id, p.pid, p.data, p.pdata, p.own, n.rows,
      case when ${withRows} then (select id from t where t.seq <= p.seq and t.id is not null order by t.seq desc limit 1) end as name
    from p
    join branch b on b.id = coalesce(p.branch, ${p.branch}::int)
    left join lateral (
      select count(*)::int as rows
      from ver
      where ${withRows}::boolean and branch = p.branch and tbl = ${uid} and seq <= p.seq
        and seq > coalesce((select max(r.seq) from rev r where r.branch = p.branch and r.seq < p.seq), 0)
    ) n on true
    where p.seq >= (select min(label) from c) and (p.own or n.rows > 0)
    order by p.seq desc
    limit ${limit}
  `);
  return rows.map((r): HistoryEntry => {
    const kind = !r.own ? undefined : r.id === null ? 'removed' : r.pid === null ? 'added' : 'changed';
    const name = r.id ?? r.pid ?? r.name;
    return {
      rev: r.at === null ? null : r.rev,
      draft: r.at === null,
      branch: r.branch,
      committedAt: r.at?.toISOString() ?? null,
      ...(id === undefined ? { table: name } : { table, id: name }),
      ...(kind ? { kind } : {}),
      ...(kind === 'changed' && r.id !== r.pid ? { renamedFrom: r.pid } : {}),
      ...(kind === 'changed' && o.fields ? { changedFields: changed(r.pdata, r.data) } : {}),
      ...(withRows ? { rows: r.rows } : {}),
      ...(id === undefined && steps(r).length ? { log: steps(r) } : {}),
    };
  });
}

// A revision as listed: its commit time, pin and message when given, and parent (the revision before it on its branch;
// for the first, the fork point).
const LISTED = sql`
  r.seq::text as rev, r.at, jsonb_strip_nulls(jsonb_build_object('pin', r.pin, 'message', r.message)) as given,
  coalesce(
    (select max(x.seq) from rev x where x.branch = r.branch and x.seq < r.seq),
    (select forked_from from branch where id = r.branch)
  )::text as parent`;
const listed = ({ at, given, ...r }: any) => ({ ...r, committedAt: at.toISOString(), ...given }); // given: pin, message

// Committed revisions of a branch, newest first.
export async function revisions(q: Q, s: Scope, branch: string, limit: number, o: Paging = {}): Promise<Revision[]> {
  const b = await point(q, s, { branch, at: 'head' });
  const { rows } = await q.query(sql`
    select ${LISTED}
    from rev r
    where r.branch = ${b.branch} and r.seq < ${after(o)}::bigint
    order by r.seq desc
    limit ${limit}
  `);
  return rows.map(listed);
}

// Revision `rev` of a live branch of a live project (of project `s` only, when given), as listed, with its branch and
// project, the next kept revision of its branch and the live branches forked at it.
export async function revisionOf(q: Q, rev: string, s?: Scope): Promise<RevisionInfo & { project: string }> {
  const { rows } = await q.query(sql`
    select ${LISTED}, b.name as branch, p.name as project,
      (select min(x.seq) from rev x where x.branch = r.branch and x.seq > r.seq)::text as next,
      array(select f.name from branch f where f.forked_from = r.seq and f.deleted is null order by f.name) as forks
    from rev r
    join branch b on b.id = r.branch
    join project p on p.id = b.project
    where r.seq = ${revNumber(rev)} and b.deleted is null and p.deleted is null
      and p.id = coalesce(${s?.project ?? null}::int, p.id)
  `);
  if (!rows[0]) throw new EngineError('not_found', `no such revision: ${rev}`);
  const { next, ...r } = listed(rows[0]);
  return { ...r, ...(next ? { next } : {}) };
}

// The newest committed revision both points see (none: an empty state), or a newer source point a whole merge into the
// target's lineage recorded and the source point sees: the target holds that state, so changes since it are what is new.
export async function baseRev(q: Q, ours: Point, theirs: Point): Promise<Point> {
  // Reader `who` sees the point (`branch`, `seq`).
  const sees = (who: Reader, branch: unknown, seq: unknown) =>
    sql`exists (select from lineage l where ${inCut(branch, seq, who)})`;
  const { rows } = await q.query(sql`
    select branch, seq as rev from rev r where ${sees(ours, sql`r.branch`, sql`r.seq`)} and ${sees(theirs, sql`r.branch`, sql`r.seq`)}
    union all
    select source, upto from merged m
    where m.whole and ${sees(ours, sql`m.branch`, sql`m.at`)} and ${sees(theirs, sql`m.source`, sql`m.upto`)}
    order by rev desc
    limit 1
  `);
  return rows[0] ?? { branch: ours.branch, rev: '0' };
}

// The source points a merge into the target's lineage recorded and the source point sees (merge.ts `history`).
export const mergedPoints = async (q: Q, ours: Point, theirs: Point): Promise<Point[]> =>
  (
    await q.query(sql`
      select m.source as branch, m.upto::text as rev
      from merged m
      join lineage l on ${inCut(sql`m.source`, sql`m.upto`, theirs)}
      where m.branch in (select ancestor from lineage where branch = ${ours.branch})
    `)
  ).rows;

// A merge of `theirs` into the Draft `p`, recorded after its base was read; `whole`: no selection, and a revision.
export const recordMerged = (q: Q, p: Point, theirs: Point, whole: boolean) =>
  q.query(sql`
    insert into merged values (${p.branch}, ${theirs.branch}, ${theirs.rev}, ${p.rev}, ${whole})
    on conflict (branch, source, upto) do update set at = ${p.rev}, whole = true where ${whole}
  `);

// Whether `from` is an ancestor point of `to` (diff.ts: a forward read).
export const isForward = async (q: Q, from: Point, to: Point): Promise<boolean> =>
  (
    await q.query(sql`
      select exists (
        select from lineage l where ${inCut(from.branch, sql`${from.rev}::bigint`, to)}
      ) as x
    `)
  ).rows[0].x;
