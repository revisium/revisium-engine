import { EngineError, type At, type Hit, type SearchOptions } from '../../../foundation/types/types.ts';
import { snapshot, type Point, type Q } from '../../../foundation/db/index.ts';
import { readPage } from '../../../foundation/kit/page.ts';
import type { Table } from '../../../runtime/plugin-host/index.ts';
import { listedByDefault, requireTables } from '../../tables/index.ts';
import { asRead, shown } from '../shown.ts';
import { matchingVersions, type Search } from '../store/search.ts';
import type { Handle, Uses } from '../types.ts';
import { admitSearch } from './admission.ts';

// Hits read as `get` reads them, by table name then id, a page in one snapshot.
export const searchAt = ({ engine, s }: Handle, at: At, text: string, o: SearchOptions = {}) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const { tables, host, after, limit } = o;
    const searched = (t: { name: string }) => (tables ? tables.includes(t.name) : listedByDefault(t.name, { host }));
    const ts = (await engine.schemas.tables(q, p)).filter(searched);
    requireTables(ts, tables);
    const cursor = after ? JSON.parse(after) : ['', ''];
    const read = (n: number) => searchHits(q, p, { tables: ts, text, after: cursor, take: n, limit: engine.scanLimit });
    const page = await readPage(limit, read, (h) => JSON.stringify([h.table, h.id]));

    return { ...page, items: await hitsShown(engine, { q, p }, ts, page.items) };
  });

async function searchHits(q: Q, p: Point, search: Search): Promise<Hit[]> {
  await admitSearch(q, search.tables, search.limit);
  if (!search.tables.length) {
    return [];
  }
  const rows = await matchingVersions(q, p, search);
  if (rows[0].n > search.limit) {
    throw new EngineError(
      'scan_refused',
      `more than ${search.limit} versions match: add a word or name the tables to search`,
    );
  }

  return rows.filter((r) => r.id !== null);
}

async function hitsShown(engine: Uses, at: { q: Q; p: Point }, ts: Pick<Table, 'name' | 'nodes'>[], hits: Hit[]) {
  const byName = new Map(ts.map((t) => [t.name, t]));
  const items = [];
  for (const name of new Set(hits.map((h) => h.table))) {
    const read = await shown(
      engine,
      at,
      byName.get(name)!.nodes,
      hits.filter((h) => h.table === name),
    );
    items.push(...read.map((r) => ({ table: name, ...asRead(r) })));
  }

  return items;
}
