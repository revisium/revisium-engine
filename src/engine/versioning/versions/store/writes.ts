// Writes of row versions into a Draft.
import sql from 'sql-template-tag';
import { ident, type Point, type Put, type Q } from '../../../foundation/db/index.ts';
import { CATALOG_SQL, ofTable, visibleAt } from './visibility.ts';
import { INSERT_VERSION, NOW, ON_VERSION_CONFLICT, keptUpdated } from './write-pieces.ts';

// A row of a table by id.
export type RowKey = { tbl: string; id: string };

// Rows put into Draft `p`: an id visible in the Draft keeps its uid (a caller that knows the uid passes it and skips the
// lookup); a row equal to the version the Draft sees (id, data and note) is not written again. Returns the uids written.
export async function insertRows(q: Q, p: Point, tbl: string, rows: Put[]): Promise<string[]> {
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
      ${keptUpdated({ uid: sql`r.uid`, id: sql`r.id`, data: sql`r.data` }, p.branch, NOW)}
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
  return res.rows.map((r) => r.uid);
}

// A new version of row `row` in Draft `p` under id `to` (null: removed), unless another row there holds `to`. Returns
// the uid written when exactly one version was.
export async function insertMove(q: Q, p: Point, row: RowKey, to: string | null): Promise<string | undefined> {
  const visibleIn = (v: string) => sql`visible(${ident(v)}.uid, ${ident(v)}.seq, ${p.branch}, ${p.rev})`,
    removing = sql`${to}::text is null`;
  const { rows } = await q.query(sql`
    with cur as (
      select v.uid, v.data, v.note, v.created, v.updated
      from ver v
      where ${ofTable(row.tbl, p)} and v.id = ${row.id} and ${visibleIn('v')}
    )
    ${INSERT_VERSION}
    select ${row.tbl}, cur.uid, ${p.rev}, ${p.branch}, ${to},
      case when ${removing} then null else cur.data end,
      case when ${removing} then null else cur.note end,
      cur.created, cur.updated
    from cur
    where not exists (select 1 from ver v where ${ofTable(row.tbl, p)} and v.id = ${to} and ${visibleIn('v')})
    ${ON_VERSION_CONFLICT}
    returning uid
  `);
  return rows.length === 1 ? rows[0].uid : undefined;
}

// Consented loss: the number of rows in the step's log entry of catalog row `tbl`, at generation `g`.
export const logLoss = (q: Q, g: Point, tbl: string, rows: number) =>
  q.query(sql`
    update ver set data = jsonb_set(data, '{log,-1,loss}', to_jsonb(${rows}::int))
    where tbl = ${CATALOG_SQL} and uid = ${tbl} and branch = ${g.branch} and seq = ${g.rev}
  `);
