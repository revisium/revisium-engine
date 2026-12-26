import sql from 'sql-template-tag';
import type { Q } from '../types.ts';

// Versions of `ver` this connection changed and has not reported yet: the count goes on across its transactions until
// a report, so a transaction subtracts the count it began with. Before `init` there is no `ver`: none.
export const WRITTEN = sql`select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::int as n from pg_stat_xact_user_tables where relid = to_regclass('ver')`;

// Autovacuum lags a large load; on older statistics a keyset scan sorts the whole id range of a table per chunk.
export async function freshStatistics(q: Q) {
  const {
    rows: [s],
  } = await q.query(
    sql`select n_mod_since_analyze > 0.1 * greatest(n_live_tup, 1000) as stale from pg_stat_user_tables where relid = 'ver'::regclass`,
  );
  if (s?.stale) {
    // `skip_locked`: never behind an index build.
    await q.query(sql`analyze (skip_locked) ver`);
  }
}
