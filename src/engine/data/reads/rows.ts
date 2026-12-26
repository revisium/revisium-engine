// Reads of rows at a point, each in one snapshot: a row, a page in id order, a query or its count (admitted alike:
// admission.ts), a text search over tables. Rows are shown as readers see them (`shown`): every reference by the id its
// row has at that point (features/refs/encode.ts `readable`), then each plugin's projection (system fields).
import type pg from 'pg';
import type { At, Paging, Query, Row, RowTimes, SearchOptions } from '../../foundation/types/types.ts';
import { served } from './admission.ts';
import type { CtxOf, Plugin, Shown } from '../../runtime/plugin-host/plugin.ts';
import type { Point, Q, Scope } from '../../foundation/db/store.ts';
import { snapshot } from '../../foundation/db/store/tx.ts';
import { readPage } from '../../foundation/kit/page.ts';
import type { Node } from '../../foundation/schema-model/tree.ts';
import { columned, queryRows, walkIndexOrder, type Count } from './store/query.ts';
import { search } from './store/search.ts';
import { getRow, listRows, versionedRows } from '../../versioning/versions/store/versions.ts';
import { listedByDefault, requireTables, type Schemas } from '../tables/catalog.ts';
import { specsOfTable } from '../indexes/index.ts';
import type { Edges } from '../refs/edges.ts';
import { readable } from '../refs/encode.ts';
import { compileQuery } from './query.ts';

export type Uses = { db: pg.Pool; plugins: Plugin[]; schemas: Schemas; edges: Edges; ctxOf: CtxOf; scanLimit: number };
// A row's times as reads show them (its version's columns), and the row as a read returns it.
export const times = ({ created, updated }: Partial<Shown>): RowTimes => ({ createdAt: created!, updatedAt: updated! });
function pub({ id, data, version, note, ...r }: Row & Shown) {
  return { id, data, version, ...times(r), ...(note && { note }) };
}

// Rows as readers see them: references by name (the version final), then each plugin's projection (system fields).
export const shown = async <R extends Shown>(
  { plugins, edges, ctxOf }: Pick<Uses, 'plugins' | 'edges' | 'ctxOf'>,
  q: Q,
  p: Point,
  nodes: Node[],
  rows: R[],
) => plugins.reduce((rs, pl) => pl.project?.(nodes, rs) ?? rs, await readable(edges, ctxOf(q, p), nodes, rows));

// The versions rows `uids` show at `p` (as `get` reads them, in that order): what a row write returns.
export const versionsOf = async (
  engine: Pick<Uses, 'plugins' | 'edges' | 'ctxOf'>,
  q: Q,
  p: Point,
  nodes: Node[],
  uids: string[],
) => (await shown(engine, q, p, nodes, await versionedRows(q, p, uids))).map((r) => r.version!);

// A query's rows at a point, or (count) their number: admitted alike (scan_refused on a big table no ready index serves).
const select = (engine: Uses, s: Scope, at: At, name: string, request: Query, count?: Count) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const t = await engine.schemas.table(q, p, name);
    const ask = await compileQuery(engine.edges, engine.ctxOf(q, p), t.nodes, request);
    columned(t.schema, ask.where); // its refusals come before scan admission
    const implied = await served(
      q,
      t.uid,
      t.schema,
      specsOfTable(engine.edges, t.schema),
      ask,
      engine.scanLimit,
      !!count,
    );
    if (implied) await walkIndexOrder(q); // served: walk the index in its order, never fetch all matches to sort them
    const rows = await queryRows(q, p, t.uid, t.schema, ask, implied, count);
    return count ? (rows as number) : (await shown(engine, q, p, t.nodes, rows as Row[])).map(pub);
  });
// A page of a query (one row more read: `next` is the last row's id, the query's `after`), or the number of its rows.
export async function query(engine: Uses, s: Scope, at: At, name: string, request: Query) {
  const read = async (n: number) => (await select(engine, s, at, name, { ...request, take: n })) as Row[];
  return readPage(request.take, read, (r) => r.id);
}
export const count = (engine: Uses, s: Scope, at: At, name: string, o: Count & Pick<Query, 'where'>) =>
  select(engine, s, at, name, { where: o.where }, { upTo: o.upTo }) as Promise<number>;

export const get = (engine: Uses, s: Scope, at: At, name: string, id: string) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const t = await engine.schemas.table(q, p, name);
    const row = await getRow(q, p, t.uid, id);
    return row && pub((await shown(engine, q, p, t.nodes, [row]))[0]);
  });
export const list = (engine: Uses, s: Scope, at: At, name: string, o: Paging = {}) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const t = await engine.schemas.table(q, p, name);
    const read = (n: number) => listRows(q, p, t.uid, o.after, n);
    const page = await readPage(o.limit, read, (r) => r.id);
    return { ...page, items: (await shown(engine, q, p, t.nodes, page.items)).map(pub) };
  });

// Every table at the point, or `tables` (store/search.ts); hits read as `get` reads them, a page in one snapshot.
export const searchAt = (engine: Uses, s: Scope, at: At, text: string, o: SearchOptions = {}) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const searched = (t: { name: string }) => (o.tables ? o.tables.includes(t.name) : listedByDefault(t.name, o));
    const ts = (await engine.schemas.tables(q, p)).filter(searched);
    requireTables(ts, o.tables);
    const after = o.after ? JSON.parse(o.after) : ['', ''];
    const read = (n: number) => search(q, p, ts, text, after, n, engine.scanLimit);
    const page = await readPage(o.limit, read, (h) => JSON.stringify([h.table, h.id]));
    const items = [];
    for (const name of new Set(page.items.map((h) => h.table)))
      items.push(
        ...(
          await shown(
            engine,
            q,
            p,
            ts.find((t) => t.name === name)!.nodes,
            page.items.filter((h) => h.table === name),
          )
        ).map((r) => ({ table: name, ...pub(r) })),
      );
    return { ...page, items };
  });
