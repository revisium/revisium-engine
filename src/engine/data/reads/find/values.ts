import type { Found } from '../../../foundation/types/types.ts';
import type { Stored } from '../../../foundation/db/index.ts';
import { getRow, listRows } from '../../../versioning/versions/index.ts';
import { shown, times } from '../shown.ts';
import { matching } from '../store/matching.ts';
import { comparePaths, valuesAt } from './places.ts';
import type { Finding, Using } from './types.ts';

export async function valuesAfterPath(f: Finding, u: Using, cursor: [string, string, string[]]) {
  const row = await getRow(f.q, f.p, u.table.uid, cursor[1]);
  const rest = await valuesOf(f, u, row ? [row] : []);

  return rest.filter((x) => comparePaths(x.path, cursor[2]) > 0);
}

// The values of the rows after id `from`, a batch at a time, onto the page until it holds more than the limit.
export async function appendValues(page: Found[], f: Finding, u: Using, from: string | null) {
  let last = from;
  while (page.length <= f.limit) {
    const rows = await listRows(f.q, f.p, u.table.uid, { after: last, limit: f.limit + 1 });
    if (!rows.length) {
      break;
    }
    page.push(...(await valuesOf(f, u, rows)));
    last = rows.at(-1)!.id;
  }
}

// As `get` reads them, each row's by path, those `where` takes.
async function valuesOf(f: Finding, u: Using, rows: Stored[]) {
  const { where } = f.options;
  const read = await shown(f.engine, f, u.table.nodes, rows);
  const found = read.flatMap((r) => {
    const row = { table: u.table.name, id: r.id, version: r.version!, ...times(r) };
    return u.places
      .flatMap((place) => valuesAt(r.data, place))
      .sort((a, b) => comparePaths(a[0], b[0]))
      .map(([path, value]): Found => ({ ...row, path, value }));
  });
  if (!where || !found.length) {
    return found;
  }
  const taken = await matching(
    f.q,
    found.map((x) => x.value),
    where,
  );

  return found.filter((_, i) => taken[i]);
}
