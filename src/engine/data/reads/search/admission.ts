import { EngineError } from '../../../foundation/types/index.ts';
import type { Q } from '../../../foundation/db/index.ts';
import { SEARCH, indexStates, tablesWithReadyIndex } from '../../indexes/index.ts';
import { versionsOfTables } from '../store/search.ts';

type Searched = { uid: string; name: string };

// A table answers through its ready search index; the others are read whole while they hold at most `limit` versions
// together.
export async function admitSearch(q: Q, ts: Searched[], limit: number) {
  const ready = await tablesWithReadyIndex(
    q,
    ts.map((t) => t.uid),
    SEARCH,
  );
  const unindexed = ts.filter((t) => !ready.has(t.uid)).map((t) => t.uid);
  const open = await versionsOfTables(q, unindexed, limit);
  if (open.reduce((n, t) => n + t.n, 0) > limit) {
    await refuseUnindexed(q, ts, open, limit);
  }
}

async function refuseUnindexed(q: Q, ts: Searched[], open: { uid: string; n: number }[], limit: number) {
  const named: string[] = [];
  for (const t of open.filter((x) => x.n).sort((x, y) => y.n - x.n)) {
    named.push(
      await namedWithState(
        q,
        ts.find((x) => x.uid === t.uid)!,
      ),
    );
  }
  throw new EngineError(
    'scan_refused',
    `more than ${limit} versions in tables without a ready search index: ${named.join(', ')}; or name the tables to search`,
  );
}

async function namedWithState(q: Q, t: Searched) {
  const [s] = await indexStates(q, t.uid, [SEARCH]);
  if (s.job) {
    return `${t.name} (building (job ${s.job}))`;
  }

  return `${t.name} (declare { "kind": "search" } in x-indexes)`;
}
