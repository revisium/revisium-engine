// Versioning core: append-only row versions stamped with a global revision number;
// a Draft is a revision whose number is already allocated; commit moves pointers. Every function
// takes the client `q` first: a pool for reads, a transaction client for writes.
import sql, { empty, join, raw, type Sql } from 'sql-template-tag';
import { EngineError, type At, type Change } from '../contract/types.ts';
import { checking, locked, noted } from './requests.ts';
import { BRANCH_LOCK, advisoryLock } from './locks.ts';
import {
  CATALOG,
  CATALOG_SQL,
  INSERT_VERSION,
  NOW,
  ON_VERSION_CONFLICT,
  VERSION,
  constant,
  headOf,
  ident,
  keptUpdated,
  keyword,
  liveAt,
  revNumber,
  uidAmong,
  visibleAt,
} from './fragments.ts';
import type { Point, Put, Q, Scope, Stored } from '../contract/store.ts';

export { CATALOG, FOREVER } from './fragments.ts';
export const SCHEMA = 'revisium';
export const MAX_UID = 'ffffffff-ffff-ffff-ffff-ffffffffffff'; // above every table and row uid (v4 and v5 uids never are)

// A SQL string literal (the generated transform SQL, transform.ts).
export const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;
// fragments.ts `liveAt` and `visibleAt` as text, for SQL composed as text (transform.ts): the reader's branch and revision are
// given as text (a column or a parameter reference).
const asText = (branch: string, rev: string) => ({ branch: raw(branch), rev: raw(rev) });
export const live = (v: string, branch: string, rev: string) => liveAt(v, asText(branch, rev)).text;
export const seen = (v: string, branch: string, rev: string) => visibleAt(v, asText(branch, rev)).text;

export const noRow = (id: string) => new EngineError('not_found', `no such row: ${id}`);

// A branch name or a revision id as a point, inside project `s` only: another project's revision is not found, nor one of a
// deleted branch (a deleted project's branches are deleted too).
export async function point(q: Q, s: Scope, at: At): Promise<Point> {
  const { rows } =
    'rev' in at
      ? await q.query(sql`
          select r.branch, r.seq as rev
          from rev r
          join branch b on b.id = r.branch
          where r.seq = ${revNumber(at.rev)} and b.project = ${s.project} and b.deleted is null
        `)
      : await q.query(sql`
          select id as branch, ${ident(at.at === 'draft' ? 'draft' : 'head')} as rev
          from branch
          where project = ${s.project} and name = ${at.branch} and deleted is null
        `);
  if (!rows[0]) throw new EngineError('not_found', `no such revision: ${JSON.stringify(at)}`);
  return rows[0];
}
// A point that must stay while the caller reads it (a merge's source): its branch row share-locked, then resolved again, so
// a squash deciding meanwhile either waits or has removed it (not_found).
export const sourcePoint = async (q: Q, s: Scope, at: At) => (
  await q.query(sql`select from branch where id = ${(await point(q, s, at)).branch} for share`),
  point(q, s, at)
);

// Locks the branch row `for share` as the first statement of a write transaction: a running
// migration, commit or revert finishes first, and every later statement sees what it committed.
// `exclusive` (a write that checks versions) also waits for and blocks every other writer. The shared
// advisory lock first: a job's `fence` queues fairly behind the writers in flight and ahead of later ones. A call with
// `expectDraft` locks exclusively; the Draft is checked against it and bumped at the commit (requests.ts).
export async function lockDraft(q: Q, s: Scope, branch: string, exclusive = false): Promise<Point> {
  const { rows } = await q.query(sql`
    with a as (
      select id, pg_advisory_xact_lock_shared(${constant(BRANCH_LOCK)}, id)
      from branch
      where project = ${s.project} and name = ${branch}
    )
    select b.id as branch, b.draft as rev
    from branch b
    join a on a.id = b.id
    where b.deleted is null
    for ${keyword(exclusive || checking() ? 'update' : 'share')} of b
  `);
  if (!rows[0]) throw new EngineError('not_found', `no such branch: ${branch}`);
  await locked(q, rows[0]);
  return rows[0];
}

// A branch's row locked against every other writer.
export const lockBranchRow = (q: Q, branch: number) =>
  q.query(sql`select id, head, draft, migrated, migrated_tables from branch where id = ${branch} for update`);

// Waits for the writers in flight and holds new ones back until the transaction ends; gives up after `timeout`.
export async function fence(q: Q, branch: number, timeout: string) {
  await q.query(sql`select set_config('lock_timeout', ${timeout}, true)`);
  await advisoryLock(q, BRANCH_LOCK, branch);
  await lockBranchRow(q, branch);
  await q.query(sql`set local lock_timeout = 0`);
}

// Catalog rows of every project share one table uid: a catalog read takes the reader's lineage only, through the
// partial index on catalog rows (schema.sql; its text predicate, never `tbl = …`, which (tbl, id, seq) serves over every
// project's catalog whatever the statistics). Any other table reads as always.
const ofTable = (tbl: string, p: Point) =>
  tbl === CATALOG
    ? sql`v.tbl::text = ${CATALOG_SQL} and v.branch = any(array(select ancestor from lineage where branch = ${p.branch}))`
    : sql`v.tbl = ${tbl}`;
// A catalog row is read without its migration log (it grows with every step); `whole`: with it. Its version is its document's
// (identity and content, no revision): a step logged on a table by a definition's save, a rename, a commit or a fork keep it.
const columns = (tbl: string, whole: boolean) =>
  tbl !== CATALOG || whole
    ? sql`uid, id, data, note, ${VERSION} from ver v`
    : sql`uid, id, x.d as data, note, left(md5(concat(v.uid, '/', x.d)), 12) as version from ver v cross join lateral (select v.data - 'log' as d) x`;

// The catalog of a point is read once per transaction (store/tx.ts `transaction` opens a memo per client and drops it at the end) and
// shared by its catalog reads until the transaction writes a catalog row (putRows, moveRow, unpublish; a publish keeps the Draft's content).
export const catalogs = new WeakMap<Q, Map<string, Promise<Stored[]>>>();
export function wrote(q: Q, tbl = CATALOG) {
  if (tbl === CATALOG) catalogs.get(q)?.clear();
}

export async function getRow(q: Q, p: Point, tbl: string, id: string, whole = false): Promise<Stored | null> {
  if (tbl === CATALOG && !whole && catalogs.has(q)) return (await listRows(q, p, tbl)).find((r) => r.id === id) ?? null;
  const { rows } = await q.query(sql`
    select ${columns(tbl, whole)} where ${ofTable(tbl, p)}
      and v.id = ${id}
      and ${visibleAt('v', p)}
  `);
  return rows[0] ?? null;
}

export async function listRows(
  q: Q,
  p: Point,
  tbl: string,
  after: string | null = null,
  limit: number | null = null,
  whole = false,
): Promise<Stored[]> {
  const memo = tbl === CATALOG && !after && limit === null && !whole ? catalogs.get(q) : undefined,
    key = `${p.branch}.${p.rev}`;
  if (memo?.has(key)) return memo.get(key)!;
  const rows = q
    .query(
      sql`
        select ${columns(tbl, whole)} where ${ofTable(tbl, p)}
          and v.id ${keyword(after === null ? '>=' : '>')} ${after ?? ''}
          and ${visibleAt('v', p)}
        order by v.id
        limit ${limit}
      `,
    )
    .then((r) => r.rows as Stored[]);
  memo?.set(key, rows);
  return rows;
}

// Create or replace rows in the locked Draft `p`. An id visible in the Draft keeps its uid
// (a caller that knows the uid passes it and skips the lookup). A row equal to the version the Draft sees (id, data and
// note) is not written again, so it keeps that version (an equal put, also over an earlier revision's row). Returns the
// uids written (a fact of them: contract/facts.ts).
export async function putRows(q: Q, p: Point, tbl: string, rows: Put[]): Promise<string[]> {
  wrote(q, tbl);
  const res = await q.query(sql`
    with r as (
      select
        coalesce(
          r.uid,
          (select v.uid from ver v where ${ofTable(tbl, p)} and v.id = r.id and visible(v.uid, v.seq, ${p.branch}, ${p.rev})),
          gen_random_uuid()
        ) as uid,
        r.id, r.data, r.note
      from jsonb_to_recordset(${JSON.stringify(rows)}) as r(id text, uid uuid, data jsonb, note jsonb)
    )
    ${INSERT_VERSION}
    select ${tbl}, r.uid, ${p.rev}, ${p.branch}, r.id, r.data, r.note,
      coalesce((select c.created from ver c where c.uid = r.uid and c.created is not null limit 1), ${NOW}),
      ${keptUpdated(sql`r.uid`, sql`r.id`, sql`r.data`, p.branch, NOW)}
    from r
    where not exists (
      select from ver v
      where ${ofTable(tbl, p)} and v.uid = r.uid and v.id = r.id and v.data = r.data
        and nullif(v.note, 'null') is not distinct from nullif(r.note, 'null') and ${visibleAt('v', p)}
    )
    ${ON_VERSION_CONFLICT},
      updated = case
        when (ver.id = excluded.id and ver.data = excluded.data) or current_setting('revisium.keep', true) = 'on' then ver.updated
        else excluded.updated
      end
    returning uid
  `);
  const uids = res.rows.map((r) => r.uid);
  if (tbl !== CATALOG && uids.length) noted('rows', () => ({ branch: p.branch, table: tbl, uids, n: uids.length }));
  return uids;
}

// The id of a row of table `tbl` holding a number JavaScript cannot hold exactly (its shortest double text reads back as another value).
export const lossy = async (q: Q, p: Point, tbl: string): Promise<string | undefined> =>
  (
    await q.query(sql`
      select v.id
      from ver v
      where v.tbl = ${tbl} and ${visibleAt('v', p)}
        and exists (
          select from jsonb_path_query(v.data, 'strict $.**') x
          where jsonb_typeof(x) = 'number' and x::text::numeric <> x::text::float8::text::numeric
        )
      limit 1
    `)
  ).rows[0]?.id;

// Rows by uid at a point (`array(...)`: through the primary key, whatever the statistics say); id null = removed.
export type AtUid = { uid: string; tbl: string; id: string | null; data: any; note: any };
export const rowsByUid = async (q: Q, p: Point, uids: string[]): Promise<AtUid[]> =>
  (
    await q.query(sql`
      select v.uid, v.tbl, v.id, v.data, v.note from ver v
      where ${uidAmong('v', uids)} and ${visibleAt('v', p)}
    `)
  ).rows;
// Rows `uids` at `p` with their stored versions (a removal's too), in that order: what a row write reads back.
export async function versionedRows(q: Q, p: Point, uids: string[]): Promise<Stored[]> {
  const { rows } = await q.query(sql`
    select uid, id, data, note, ${VERSION} from ver v
    where ${uidAmong('v', uids)} and ${visibleAt('v', p)}
  `);
  const byUid = new Map(rows.map((r) => [r.uid, r]));
  return uids.map((u) => byUid.get(u)!);
}
export const rowsAt = async (q: Q, p: Point, uids: string[]): Promise<Map<string, Omit<AtUid, 'uid'>>> =>
  new Map((await rowsByUid(q, p, uids)).map((r) => [r.uid, r]));

// Writes a new version of an existing row under id `to`; `to` = null deletes the row. Returns its uid.
export async function moveRow(q: Q, p: Point, tbl: string, id: string, to: string | null): Promise<string> {
  wrote(q, tbl);
  const visibleIn = (v: string) => sql`visible(${ident(v)}.uid, ${ident(v)}.seq, ${p.branch}, ${p.rev})`,
    removing = sql`${to}::text is null`;
  const { rows } = await q.query(sql`
    with cur as (
      select v.uid, v.data, v.note, v.created, v.updated
      from ver v
      where ${ofTable(tbl, p)} and v.id = ${id} and ${visibleIn('v')}
    )
    ${INSERT_VERSION}
    select ${tbl}, cur.uid, ${p.rev}, ${p.branch}, ${to},
      case when ${removing} then null else cur.data end,
      case when ${removing} then null else cur.note end,
      cur.created, cur.updated
    from cur
    where not exists (select 1 from ver v where ${ofTable(tbl, p)} and v.id = ${to} and ${visibleIn('v')})
    ${ON_VERSION_CONFLICT}
    returning uid
  `);
  const op = to === null ? 'remove' : 'rename';
  if (rows.length && tbl !== CATALOG)
    noted('rows', () => ({ branch: p.branch, table: tbl, uids: [rows[0].uid], n: 1, op }));
  if (rows.length === 1) return rows[0].uid as string;
  if (!(await getRow(q, p, tbl, id))) throw noRow(id);
  throw new EngineError('exists', `id taken: ${to}`);
}

// Two points compared (the diff, the changes of a merge): `from` and `to`.
type Sides = { from: Point; to: Point };
// Per ancestor branch, the revision range one side sees and the other does not (none seen: from 0); at most one of the
// two is not empty per ancestor.
const ranges = ({ from, to }: Sides) => sql`
  select l.ancestor, least(coalesce(o.upto, 0), ${from.rev}) as lo, least(l.upto, ${to.rev}) as hi
  from lineage l
  left join lineage o on o.branch = ${from.branch} and o.ancestor = l.ancestor
  where l.branch = ${to.branch}
  union all
  select l.ancestor, least(coalesce(o.upto, 0), ${to.rev}), least(l.upto, ${from.rev})
  from lineage l
  left join lineage o on o.branch = ${to.branch} and o.ancestor = l.ancestor
  where l.branch = ${from.branch}`;
// Rows written in those ranges are the candidates (`c`: tbl, uid, and what else the caller orders by), each compared as seen
// from both sides: uid, table uid, id, data and note at each. A row of a table that neither side has (created and deleted
// in between) is no change. `byTable` (diff, compare): a row counts at a side only while its table is there (`ft`, `tt`: the
// tables each side has).
const changes = (s: Sides, c: Sql, byTable = false) => {
  const tableThere = (side: string) =>
    byTable ? sql`and (c.tbl = ${CATALOG_SQL} or c.tbl in (select uid from ${ident(side)}))` : empty;
  return sql`
  with ranges as (${ranges(s)}),
  ${byTable ? sql`ft as (${tablesAt(s.from)}), tt as (${tablesAt(s.to)}),` : empty}
  c as (${c}),
  d as (
    select c.*, f.id as from_id, t.id as to_id, f.data as from_data, t.data as to_data, f.note as from_note, t.note as to_note
    from c
    left join lateral (   -- limit 1: a lookup per candidate, not a join
      select tbl, id, data, note from ver v where uid = c.uid and ${visibleAt('v', s.from)} ${tableThere('ft')} limit 1
    ) f on true
    left join lateral (
      select tbl, id, data, note from ver v where uid = c.uid and ${visibleAt('v', s.to)} ${tableThere('tt')} limit 1
    ) t on true
    where (f.id is distinct from t.id or f.data is distinct from t.data or nullif(f.note, 'null') is distinct from nullif(t.note, 'null'))   -- a JSON null note is none
      and (
        c.tbl = ${CATALOG_SQL}
        or exists (
          select from ver w
          where w.uid = c.tbl and w.id is not null and (${visibleAt('w', s.from)} or ${visibleAt('w', s.to)})
        )
      )
  )`;
};
// The uids of the tables a point has.
const tablesAt = (p: Point) =>
  sql`select v.uid from ver v where ${ofTable(CATALOG, p)} and v.id is not null and ${visibleAt('v', p)}`;
// The rows of the tables in `has` and not in `lacks` (CTEs of `changes`), as point `p` sees them: the diff lists each.
const rowsOfTablesOnly = (has: string, lacks: string, p: Point) => sql`
  select v.tbl, v.uid
  from ver v
  where v.tbl in (select uid from ${ident(has)} except select uid from ${ident(lacks)})
    and v.id is not null and ${visibleAt('v', p)}`;
// The versions written in the ranges (offset 0: one index range scan per range).
const IN_RANGES = sql`ranges r cross join lateral (select tbl, uid from ver where branch = r.ancestor and seq > r.lo and seq <= r.hi offset 0) v`;
// Every changed row between the points: all its columns, or as the diff lists them (`listed`): its ids, whether its data
// changed, its kind and its table's name at `to` (at `from` when the table is gone; a catalog row's: its own id); there a
// table one side lacks lists the rows the other side has (added or removed) and none it lacks.
const allChanges = ({ from, to }: Sides, listed: boolean) => sql`
  ${changes(
    { from, to },
    listed
      ? sql`
        select v.tbl, v.uid from ${IN_RANGES}
        union ${rowsOfTablesOnly('ft', 'tt', from)}
        union ${rowsOfTablesOnly('tt', 'ft', to)}`
      : sql`select distinct v.tbl, v.uid from ${IN_RANGES}`,
    listed,
  )}
  select ${listed ? sql`d.tbl, d.from_id, d.to_id, d.from_data is distinct from d.to_data as modified, ${KIND}, ${tableName(from, to)}` : sql`*`}
  from d`;
const KIND = sql`case when d.from_id is null then 'added' when d.to_id is null then 'removed' else 'changed' end as kind`;
const tableName = (from: Point, to: Point) => sql`
  case when d.tbl = ${CATALOG} then coalesce(d.to_id, d.from_id) else coalesce(
    (select id from ver v where v.uid = d.tbl and ${visibleAt('v', to)}),
    (select id from ver v where v.uid = d.tbl and ${visibleAt('v', from)})
  ) end as tname`;
export type Changed = {
  uid: string;
  tbl: string;
  from_id: string | null;
  to_id: string | null;
  from_data: any;
  to_data: any;
  from_note?: any;
  to_note?: any;
};
export const changedRows = async (q: Q, from: Point, to: Point): Promise<Changed[]> =>
  (await q.query(allChanges({ from, to }, false))).rows;

// The compare walk (../diff.ts): the ranges that are not empty, by ancestor.
export type Range = { ancestor: number; lo: string; hi: string };
export const changeRanges = async (q: Q, from: Point, to: Point): Promise<Range[]> =>
  (
    await q.query(sql`
      with ranges as (${ranges({ from, to })})
      select ancestor, lo::text, hi::text
      from ranges
      where lo < hi
      order by ancestor
    `)
  ).rows;
// The tables one side lacks, by uid, each with the side that has it: their rows are the walk's last pass, not range
// candidates (diff lists them as that side sees them).
export type OneSided = { tbl: string; branch: number; rev: string };
export const oneSided = async (q: Q, from: Point, to: Point): Promise<OneSided[]> =>
  (
    await q.query(sql`
      with ft as (${tablesAt(from)}), tt as (${tablesAt(to)})
      select uid as tbl, ${from.branch}::int as branch, ${from.rev}::text as rev
      from (select uid from ft except select uid from tt) x
      union all
      select uid, ${to.branch}::int, ${to.rev}::text
      from (select uid from tt except select uid from ft) y
      order by tbl
    `)
  ).rows;
// The next `n` rows of those tables after `after` (tbl, id), as the side that has each sees them, in (tbl, id) order.
export const oneSidedRows = async (
  q: Q,
  tables: OneSided[],
  after: string[],
  tbls: string[] | null,
  n: number,
): Promise<Candidate[]> =>
  (
    await q.query(sql`
      select x.*
      from unnest(${tables.map((t) => t.tbl)}::uuid[], ${tables.map((t) => t.branch)}::int[], ${tables.map((t) => t.rev)}::bigint[])
        s(tbl, branch, rev)
      cross join lateral (
        select v.seq::text, v.tbl, v.id, v.uid, true as newest
        from ver v
        where v.tbl = s.tbl and v.id is not null and (v.tbl, v.id) > (${after[0]}::uuid, ${after[1]})
          and ${visibleAt('v', { branch: sql`s.branch`, rev: sql`s.rev` })}
        order by v.id
        limit ${n}
      ) x
      where s.tbl >= ${after[0]}::uuid and s.tbl = any(coalesce(${tbls}::uuid[], array[s.tbl]))
      order by x.tbl, x.id
      limit ${n}
    `)
  ).rows;
// The next `n` versions written in range `r` after `after`, in tables `tbls` (null: all) and none of the tables in `skip`, in
// the order of an index: pass 0 rows by (seq, tbl, id), pass 1 removals by (seq, uid). `newest`: no later version of its row
// lies in any range (each row once).
export type Candidate = { seq: string; tbl: string; id: string | null; uid: string; newest: boolean };
export const candidates = async (
  q: Q,
  from: Point,
  to: Point,
  r: Range,
  pass: number,
  after: string[],
  tbls: string[] | null,
  skip: string[],
  n: number,
): Promise<Candidate[]> => {
  const key = ident(pass ? 'v.uid' : 'v.tbl, v.id');
  return (
    await q.query(sql`
      with ranges as (${ranges({ from, to })})
      select v.seq::text, v.tbl, v.id, v.uid,
        not exists (
          select from ranges x
          join ver w on w.uid = v.uid and w.branch = x.ancestor and w.seq > greatest(x.lo, v.seq) and w.seq <= x.hi
        ) as newest
      from ver v
      where v.branch = ${r.ancestor} and v.seq > ${r.lo} and v.seq <= ${r.hi}
        and v.id is ${keyword(pass ? '' : 'not ')}null and v.tbl = any(coalesce(${tbls}::uuid[], array[v.tbl]))
        and v.tbl <> all(${skip}::uuid[])
        and (v.seq, ${key}) > (${join(after)})
      order by v.seq, ${key}
      limit ${n}
    `)
  ).rows;
};
// The changes among listed candidate rows, in the listed order; data as JSON text.
export const changedPage = async (
  q: Q,
  from: Point,
  to: Point,
  listed: { tbl: string; uid: string }[],
): Promise<(Changed & { from_text: string | null; to_text: string | null })[]> => {
  const tbls = listed.map((c) => c.tbl),
    uids = listed.map((c) => c.uid);
  const c = sql`select * from unnest(${tbls}::uuid[], ${uids}::uuid[]) with ordinality x(tbl, uid, o)`;
  return (
    await q.query(sql`
      ${changes({ from, to }, c, true)}
      select d.*, d.from_data::text as from_text, d.to_data::text as to_text
      from d
      order by d.o
    `)
  ).rows;
};

// Whether anything differs between two points: the diff is net (a row edited and edited back is no change). No distinct:
// a candidate twice is harmless here, and the scan stops at the first that differs.
export const hasChanges = async (q: Q, from: Point, to: Point): Promise<boolean> =>
  (
    await q.query(
      sql`${changes({ from, to }, sql`select v.tbl, v.uid from ${IN_RANGES}`)} select exists (select from d) as x`,
    )
  ).rows[0].x;

// Table names are looked up at `to` (at `from` when the table is gone).
export async function diffRows(q: Q, from: Point, to: Point): Promise<Change[]> {
  const { rows } = await q.query(allChanges({ from, to }, true));
  return rows.map((r): Change => ({
    table: r.tname,
    ...(r.tbl === CATALOG ? {} : { id: r.to_id ?? r.from_id }),
    kind: r.kind,
    ...(r.kind === 'changed' && r.from_id !== r.to_id ? { renamedFrom: r.from_id } : {}),
    modified: r.modified,
  }));
}
// The entries of the diff counted by table, kind and whether they are the table's own (catalog) entries.
export const changeCounts = async (q: Q, from: Point, to: Point): Promise<ChangeCount[]> =>
  (
    await q.query(sql`
      select c.tname as "table", c.tbl = ${CATALOG} as own, c.kind, count(*)::int as n
      from (${allChanges({ from, to }, true)}) c
      group by 1, 2, 3
    `)
  ).rows;
export type ChangeCount = { table: string; own: boolean; kind: Change['kind']; n: number };

// Uids of rows by (table uid, id) at the point, keyed `tbl/id`.
export const uidsById = async (q: Q, p: Point, tbls: string[], ids: string[]) =>
  new Map(
    (
      await q.query(sql`
        select s.t || '/' || s.i as key, v.uid
        from unnest(${tbls}::uuid[], ${ids}::text[]) s(t, i)
        join ver v on v.tbl = s.t and v.id = s.i
        where ${visibleAt('v', p)}
      `)
    ).rows.map((r) => [r.key as string, r.uid as string]),
  );
// The merges in a branch's Draft stop being whole (a full revert, a partial commit or revert): the next merge's base is not their point.
export const unmerged = (branch: number) =>
  sql`
    update merged set whole = false
    where branch = ${branch} and at > ${headOf(branch)}`;

// Rows among `uids` whose id another row also holds at the point (both sides added or renamed to one id).
export const taken = async (q: Q, p: Point, uids: string[]): Promise<{ tbl: string; id: string }[]> =>
  (
    await q.query(sql`
      select v.tbl, v.id
      from ver v
      where v.uid = any(${uids}::uuid[]) and v.id is not null and ${visibleAt('v', p)}
        and exists (select from ver w where w.tbl = v.tbl and w.id = v.id and w.uid <> v.uid and ${visibleAt('w', p)})
    `)
  ).rows;

// Consented loss: the number of rows in the step's log entry of catalog row `tbl`.
export const logLoss = (q: Q, tbl: string, branch: number, rows: number, seq: string | null) =>
  q.query(sql`
    update ver set data = jsonb_set(data, '{log,-1,loss}', to_jsonb(${rows}::int))
    where tbl = ${CATALOG_SQL} and uid = ${tbl} and branch = ${branch} and seq = ${seq}
  `);
