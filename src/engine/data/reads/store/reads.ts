// Typed reads for plugins, bound to a transaction (or a read snapshot) and a point: plugins hold no SQL on row versions.
// A field path is the plugin form ('a.b', 'a[]', 'a[].b'); its index (store/indexes.ts: a key, or a set) serves `byValue`
// and `referrers`.
import { EngineError, type Backlink } from '../../../foundation/types/types.ts';
import { key, values as elementsOf } from '../../indexes/store/indexes.ts';
import sql, { empty, join, raw, type Sql } from 'sql-template-tag';
import { rowsByUid } from '../../../versioning/versions/store/versions.ts';
import { UP_TO_DRAFT, liveAt, uidAmong, visibleAt } from '../../../versioning/versions/store/fragments.ts';
import { keyword } from '../../../foundation/db/store/fragments.ts';
import type { Point, Q } from '../../../foundation/db/store.ts';
import { seq } from '../../../foundation/kit/data.ts';
import { format, segments } from '../../../foundation/schema-model/tree.ts';
import type { Found, Reads, Ref } from '../../../runtime/plugin-host/plugin.ts';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The values among `xs` that are uuids (another value is never a row's uid).
const uuidsOf = (xs: string[]) => xs.filter((x) => UUID.test(x));

// Refuses a field path not of the plugin form; says whether it goes through an array.
export function valuePath(path: string) {
  if (!/^\w+(\[\])*(\.\w+(\[\])*)*$/.test(path)) throw new EngineError('unsupported', `link path: ${path}`);
  return { array: path.includes('[]') };
}

// Version v is a row of table `uid` whose field `path` holds `value` (`many`: one of the values; an array field: in any
// element: one index probe per value), written so its index matches (the key expression is literal, store/indexes.ts).
function holds(uid: string, path: string, value: unknown, many = false) {
  const k = raw(key({ path, type: 'text' })),
    inArray = valuePath(path).array,
    elements = raw(elementsOf(path));
  const held = inArray
    ? many
      ? sql`${elements} @> any(array(select jsonb_build_array(x) from unnest(${value}::text[]) x))`
      : sql`${elements} @> jsonb_build_array(${value}::text)`
    : many
      ? sql`${k} = any(${value}::text[])`
      : sql`${k} = ${value}::text`;
  return sql`v.tbl = ${uid} and ${held}`;
}

export const reads = (q: Q, p: Point): Reads => {
  const run = async (s: Sql) => (await q.query(s)).rows;
  const at = visibleAt('v', p);
  return {
    // Rows of table `tbl` with these ids, in id order (a refusal names them so).
    byId: (tbl: string, ids: string[]): Promise<Found[]> =>
      run(
        sql`select v.uid, v.tbl, v.id, v.data, v.note from ver v where v.tbl = ${tbl} and v.id = any(${ids}::text[]) and ${at} order by v.id`,
      ),
    byUid: async (uids: string[]): Promise<Found[]> => (await rowsByUid(q, p, uids)) as Found[],
    // Rows of table `tbl` whose field at one of `paths` holds one of `values` (an array path: in any element): any `cap`
    // of them, or all in id order.
    byValue: (tbl: string, paths: string[], values: string[], cap?: number): Promise<Found[]> =>
      run(sql`
        select v.uid, v.tbl, v.id, v.data from ver v
        where (${join(
          paths.map((path) => holds(tbl, path, values, true)),
          ' or ',
        )}) and ${at}
        ${cap ? sql`limit ${cap}` : sql`order by v.id`}
      `),
    // Per value of `values`, the first `limit` rows of table `tbl` (in id order, with notes and creation times) whose
    // scalar field `path` holds it.
    referring: (tbl: string, path: string, values: string[], limit: number): Promise<Found[]> =>
      run(sql`
        select v.*
        from unnest(${values}::text[]) t(x),
        lateral (
          select v.uid, v.tbl, v.id, v.data, v.note, v.created from ver v
          where v.tbl = ${tbl} and ${raw(key({ path, type: 'text' }))} = t.x and ${at}
          order by v.id limit ${limit}
        ) v
      `),
    // Of these uids, those that are no live row of table `tbl` (absent: none) at the point (not a uid: never one).
    absent: async (tbl: string | undefined, uids: string[]): Promise<string[]> => {
      const ok = uuidsOf(uids),
        live = new Set((await rowsByUid(q, p, ok)).filter((r) => r.id !== null && r.tbl === tbl).map((r) => r.uid));
      return uids.filter((u) => !live.has(u));
    },
    // The last id each of these row uids held on any branch of the reader's project (the name of a target gone at the point, in a refusal).
    lastNames: async (uids: string[]): Promise<{ uid: string; id: string }[]> =>
      run(sql`
        select distinct on (v.uid) v.uid, v.id from ver v
        where ${uidAmong('v', uuidsOf(uids))} and v.id is not null
          and v.branch in (select id from branch where project = (select project from branch where id = ${p.branch}))
        order by v.uid, v.seq desc
      `),
    // Ids at the point of these row uids (the visible names of references).
    names: async (uids: string[]): Promise<{ uid: string; id: string }[]> =>
      (await rowsByUid(q, p, uuidsOf(uids))).filter((r) => r.id !== null).map((r) => ({ uid: r.uid, id: r.id! })),
    // Rows holding value `id`, per field of `refs`, counted up to `cap` (a row holding it twice in an array: once).
    counts: async (refs: Ref[], id: string, cap?: number) => {
      const bounded = cap === undefined ? empty : sql`limit ${cap}`;
      return seq(refs, async (f) => ({
        table: f.table,
        path: segments(f.path),
        rows: Number(
          (
            await run(sql`
              select count(*)
              from (select from ver v where ${holds(f.uid, f.path, id)} and ${at} ${bounded}) c
            `)
          )[0].count,
        ),
      }));
    },
    // Rows holding value `id` in one of the fields `refs`, ordered by (table, id, path) after `after`. Per field: candidate
    // versions from its index in id order; live drops versions ended within the reader's cut before visible(), which runs
    // only until the page fills.
    async referrers(refs: Ref[], id: string, after?: Backlink, limit = 100): Promise<Backlink[]> {
      const fs = refs.filter((f) => !after || f.table >= after.table),
        tables = [...new Set(fs.map((f) => f.table))];
      if (!fs.length) return [];
      const parts = fs.map((f) => {
        const same = after?.table === f.table,
          from = keyword(same && f.path <= format(after.path) ? '>' : '>=');
        return sql`(
          select ${tables.indexOf(f.table)}::int as t, id, ${f.path}::text as path
          from (
            select v.uid, v.seq, v.id from ver v
            where ${holds(f.uid, f.path, id)} and ${liveAt('v', p)} and v.id ${from} ${same ? after.id : ''}
            order by v.id offset 0
          ) c
          where visible(c.uid, c.seq, ${p.branch}, ${p.rev})
          limit ${limit}
        )`;
      });
      const page = await run(
        sql`select * from (${join(parts, ' union all ')}) u order by t, id, path collate "C" limit ${limit}`,
      );
      return page.map((r) => ({ table: tables[r.t], id: r.id, path: segments(r.path) }));
    },
    // Id and data of every stored version of these ids of table `tbl`, on any branch (a file a row ever held); no other job's
    // generation (it may be cleaned).
    everHeld: async (tbl: string, ids: string[]): Promise<{ id: string; data: any }[]> =>
      run(sql`
        select id, data from ver v
        where tbl = ${tbl} and id = any(${ids}::text[]) and data is not null
          and (${UP_TO_DRAFT} or seq = ${p.rev})
      `),
    // Ids of rows of table `tbl` written at this point (seq = its revision) whose data matches one of the jsonpaths.
    writtenMatching: async (tbl: string, jsonpaths: string[]): Promise<string[]> =>
      (
        await run(sql`
          select id from ver
          where branch = ${p.branch} and seq = ${p.rev} and tbl = ${tbl} and id is not null
            and exists (select from unnest(${jsonpaths}::text[]) p where jsonb_path_exists(data, p::jsonpath))
          order by id
        `)
      ).map((r) => r.id),
  };
};
