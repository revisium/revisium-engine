import type pg from 'pg';
import type { At, DiffSummary } from '../../foundation/types/types.ts';
import { type Point, type Q, type Scope, SNAPSHOT, point, transaction } from '../../foundation/db/index.ts';
import { changeCounts, diffRows } from '../../versioning/versions/index.ts';

export function diff(db: pg.Pool, s: Scope, span: { from: At; to: At }, o: { summary?: boolean } = {}) {
  const read = o.summary ? summary : diffRows;
  return transaction(db, async (c) => read(c, await point(c, s, span.from), await point(c, s, span.to)), SNAPSHOT);
}

// A table's own change is `replaced` when one table of that name went and another came.
async function summary(q: Q, from: Point, to: Point): Promise<DiffSummary> {
  const none = () => ({ added: 0, removed: 0, changed: 0 });
  const out: DiffSummary = { total: none(), tables: {} };
  for (const { table, own, kind, n } of await changeCounts(q, from, to)) {
    const counts = (out.tables[table] ??= none());
    if (own) {
      counts.table = counts.table && counts.table !== kind ? 'replaced' : kind;
    } else {
      counts[kind] += n;
      out.total[kind] += n;
    }
  }

  return out;
}
