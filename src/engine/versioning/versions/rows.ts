// Rows of a table at a point: read, put and moved in a Draft. The catalog of a point is read once per transaction and
// shared by its reads until the transaction writes a catalog row.
import { catalogs, type Point, type Put, type Q, type Stored } from '../../foundation/db/index.ts';
import { EngineError } from '../../foundation/types/index.ts';
import { noted } from '../call-context/index.ts';
import { selectRow, selectRows, type Page } from './store/rows.ts';
import { insertMove, insertRows, type RowKey } from './store/writes.ts';
import { CATALOG } from './constants.ts';

export const noRow = (id: string) => new EngineError('not_found', `no such row: ${id}`);

export function wrote(q: Q, tbl = CATALOG) {
  if (tbl === CATALOG) {
    catalogs.get(q)?.clear();
  }
}

export async function getRow(q: Q, p: Point, tbl: string, id: string): Promise<Stored | null> {
  if (tbl === CATALOG && catalogs.has(q)) {
    return (await catalogRows(q, p)).find((r) => r.id === id) ?? null;
  }
  return selectRow(q, p, { tbl, id }, false);
}

// A catalog row with its migration log.
export const catalogRowWithLog = (q: Q, p: Point, id: string) => selectRow(q, p, { tbl: CATALOG, id }, true);

export function listRows(q: Q, p: Point, tbl: string, page: Page = {}): Promise<Stored[]> {
  if (tbl === CATALOG && page.after == null && page.limit == null) {
    return catalogRows(q, p);
  }
  return selectRows(q, p, tbl, page);
}

// Every catalog row of the point; `whole`: with the migration logs, never shared.
export function catalogRows(q: Q, p: Point, whole = false): Promise<Stored[]> {
  const memo = whole ? undefined : catalogs.get(q);
  const key = `${p.branch}.${p.rev}`;
  const known = memo?.get(key);
  if (known) {
    return known;
  }
  const rows = selectRows(q, p, CATALOG, { whole });
  memo?.set(key, rows);
  return rows;
}

// Create or replace rows in the locked Draft `p` (store/writes.ts `insertRows`); an equal put keeps the version the
// Draft sees. Returns the uids written, noted as a fact of the call.
export async function putRows(q: Q, p: Point, tbl: string, rows: Put[]): Promise<string[]> {
  wrote(q, tbl);
  const uids = await insertRows(q, p, tbl, rows);
  if (tbl !== CATALOG && uids.length) {
    noted('rows', () => ({ branch: p.branch, table: tbl, uids, n: uids.length }));
  }
  return uids;
}

// Writes a new version of an existing row under id `to`; `to` = null deletes the row. Returns its uid. Refused when the
// row is not there (not_found) or `to` is taken (exists).
export async function moveRow(q: Q, p: Point, row: RowKey, to: string | null): Promise<string> {
  wrote(q, row.tbl);
  const uid = await insertMove(q, p, row, to);
  if (uid === undefined) {
    throw await refusedMove(q, p, row, to);
  }
  if (row.tbl !== CATALOG) {
    noted('rows', () => ({
      branch: p.branch,
      table: row.tbl,
      uids: [uid],
      n: 1,
      op: to === null ? 'remove' : 'rename',
    }));
  }
  return uid;
}

async function refusedMove(q: Q, p: Point, row: RowKey, to: string | null): Promise<EngineError> {
  if (!(await getRow(q, p, row.tbl, row.id))) {
    return noRow(row.id);
  }
  return new EngineError('exists', `id taken: ${to}`);
}
