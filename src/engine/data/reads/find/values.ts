import type { Found } from '../../../foundation/types/types.ts';
import type { Stored } from '../../../foundation/db/index.ts';
import { getRow, listRows } from '../../../versioning/versions/index.ts';
import { shown, times } from '../shown.ts';
import { matching } from '../store/matching.ts';
import { comparePaths, valuesAt } from './places.ts';
import type { Finding, Using } from './types.ts';

// The cursor row's values past its path.
export async function valuesAfterPath(f: Finding, u: Using, [, id, path]: [string, string, string[]]) {
  const row = await getRow(f.q, f.p, u.table.uid, id);
  const rest = await valuesOf(f, u, row ? [row] : []);

  return rest.filter((x) => comparePaths(x.path, path) > 0);
}

// The values of the rows after id `from`, page by page, until more than `room` are found.
export async function valuesFrom(f: Finding, u: Using, from: string | null, room: number) {
  const found: Found[] = [];
  let last = from;
  while (found.length <= room) {
    const rows = await listRows(f.q, f.p, u.table.uid, { after: last, limit: f.limit + 1 });
    if (!rows.length) {
      break;
    }
    found.push(...(await valuesOf(f, u, rows)));
    last = rows.at(-1)!.id;
  }

  return found;
}

// As `get` reads them, each row's by path, those `where` takes.
async function valuesOf(f: Finding, u: Using, rows: Stored[]) {
  const read = await shown(f.engine, f, u.table.nodes, rows);
  const found = read.flatMap((r) => {
    const row = { table: u.table.name, id: r.id, version: r.version!, ...times(r) };
    return u.places
      .flatMap((place) => valuesAt(r.data, place))
      .sort((a, b) => comparePaths(a[0], b[0]))
      .map(([path, value]): Found => ({ ...row, path, value }));
  });
  if (!f.where || !found.length) {
    return found;
  }
  const taken = await matching(
    f.q,
    found.map((x) => x.value),
    f.where,
  );

  return found.filter((_, i) => taken[i]);
}
