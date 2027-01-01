// Reads of row versions at a point.
import sql from 'sql-template-tag';
import { keyword, type Point, type Q, type Stored } from '../../../foundation/db/index.ts';
import { CATALOG } from '../constants.ts';
import { VERSION } from './tokens.ts';
import { ofTable, uidAmong, visibleAt } from './visibility.ts';

// A page of a table's rows: after id `after` (null: from the first), at most `limit` (null: all).
export type Page = { after?: string | null; limit?: number | null };

// A catalog row is read without its migration log (it grows with every step); `whole`: with it. Its version is its document's
// (identity and content, no revision): a step logged on a table by a definition's save, a rename, a commit or a fork keep it.
const columns = (tbl: string, whole: boolean) =>
  tbl !== CATALOG || whole
    ? sql`uid, id, data, note, ${VERSION} from ver v`
    : sql`uid, id, x.d as data, note, left(md5(concat(v.uid, '/', x.d)), 12) as version from ver v cross join lateral (select v.data - 'log' as d) x`;

export async function selectRow(
  q: Q,
  p: Point,
  row: { tbl: string; id: string },
  whole: boolean,
): Promise<Stored | null> {
  const { rows } = await q.query(sql`
    select ${columns(row.tbl, whole)} where ${ofTable(row.tbl, p)}
      and v.id = ${row.id}
      and ${visibleAt('v', p)}
  `);
  return rows[0] ?? null;
}

export async function selectRows(q: Q, p: Point, tbl: string, page: Page & { whole?: boolean }): Promise<Stored[]> {
  const after = page.after ?? null;
  const { rows } = await q.query(sql`
    select ${columns(tbl, !!page.whole)} where ${ofTable(tbl, p)}
      and v.id ${keyword(after === null ? '>=' : '>')} ${after ?? ''}
      and ${visibleAt('v', p)}
    order by v.id
    limit ${page.limit ?? null}
  `);
  return rows;
}

// Rows by uid at a point (`array(...)`: through the primary key, whatever the statistics say); id null = removed.
export type AtUid = { uid: string; tbl: string; id: string | null; data: any; note: any };

export const rowsByUid = async (q: Q, p: Point, uids: string[]): Promise<AtUid[]> =>
  (
    await q.query(sql`
      select v.uid, v.tbl, v.id, v.data, v.note from ver v
      where ${uidAmong('v', uids)} and ${visibleAt('v', p)}
    `)
  ).rows;

export const rowsAt = async (q: Q, p: Point, uids: string[]): Promise<Map<string, Omit<AtUid, 'uid'>>> =>
  new Map((await rowsByUid(q, p, uids)).map((r) => [r.uid, r]));

// Rows `uids` at `p` with their stored versions (a removal's too), in that order: what a row write reads back.
export async function versionedRows(q: Q, p: Point, uids: string[]): Promise<Stored[]> {
  const { rows } = await q.query(sql`
    select uid, id, data, note, ${VERSION} from ver v
    where ${uidAmong('v', uids)} and ${visibleAt('v', p)}
  `);
  const byUid = new Map(rows.map((r) => [r.uid, r]));
  return uids.map((u) => byUid.get(u)!);
}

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
