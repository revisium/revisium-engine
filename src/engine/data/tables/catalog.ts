import { EngineError } from '../../foundation/types/index.ts';
import type { Point, Put, Q, Stored } from '../../foundation/db/index.ts';
import { CATALOG, catalogRows, getRow, putRows } from '../../versioning/versions/index.ts';
import { kindOf, noTable } from './names.ts';

export type Catalog = Record<'content' | 'tables' | 'defs', Stored[]>;

export async function catalog(q: Q, p: Point, withLogs = false): Promise<Catalog> {
  const content = await catalogRows(q, p, withLogs);
  const of = (k: string) => content.filter((r) => kindOf(r.id) === k);
  return { content, tables: of('table'), defs: of('def') };
}

// No hooks here: each caller runs those its change needs (a created table and a merge pass schema events).
export const writeCatalog = (q: Q, p: Point, rows: Put[]) => putRows(q, p, CATALOG, rows);

export async function tableRow(q: Q, p: Point, name: string) {
  if (kindOf(name) !== 'table') {
    throw noTable(name);
  }
  const row = await getRow(q, p, CATALOG, name);
  if (!row) {
    throw noTable(name);
  }

  return row;
}

// The catalog row `id` among `rows` (none: gone) must still show the expected version.
export function expectVersion(rows: Stored[], id: string, expect?: string) {
  const stale = expect !== undefined && rows.find((r) => r.id === id)?.version !== expect;
  if (stale) {
    throw new EngineError('conflict', `changed since read: ${id}`, [{ table: id }]);
  }
}
