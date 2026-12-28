import type { At, FindOptions, Found, Path } from '../../../foundation/types/types.ts';
import { snapshot } from '../../../foundation/db/index.ts';
import { LIMIT, pageOf } from '../../../foundation/kit/page.ts';
import type { Handle } from '../types.ts';
import { admitTables, tablesUsing } from './tables.ts';
import type { Finding, Using } from './types.ts';
import { valuesAfterPath, valuesFrom } from './values.ts';

type Cursor = [table: string, id: string, path: Path];

// Every value of one definition in every table at a point, by table name, row id, then path, paged across tables.
export const findAt = ({ engine, s }: Handle, at: At, ref: string, o: FindOptions = {}) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const f: Finding = { engine, q, p, where: o.where, limit: o.limit ?? LIMIT };
    const using = await tablesUsing(f, ref, o.tables);
    await admitTables(q, using, engine.scanLimit);
    const after: Cursor | undefined = o.after ? JSON.parse(o.after) : undefined;
    const found = await valuesPast(f, using, after);

    return pageOf(found, f.limit, (x) => JSON.stringify([x.table, x.id, x.path]));
  });

async function valuesPast(f: Finding, using: Using[], after: Cursor | undefined): Promise<Found[]> {
  const found: Found[] = [];
  for (const u of using.filter((x) => !after || x.table.name >= after[0])) {
    const resumed = after?.[0] === u.table.name ? after : undefined;
    if (resumed) {
      found.push(...(await valuesAfterPath(f, u, resumed)));
    }
    found.push(...(await valuesFrom(f, u, resumed?.[1] ?? null, f.limit - found.length)));
  }

  return found;
}
