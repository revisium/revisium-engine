import { EngineError } from '../../../foundation/types/types.ts';
import type { Q } from '../../../foundation/db/index.ts';
import { FIRST_N, seq } from '../../../foundation/kit/data.ts';
import { refPaths } from '../../../foundation/schema-model/definitions.ts';
import { BUILTIN, DEF, requireTables } from '../../tables/index.ts';
import { versionsUpTo } from '../store/scan.ts';
import type { Finding, Using } from './types.ts';

// By name; a definition is named as in `setDefinition` (a project one by its bare name) or as its `$ref`.
export async function tablesUsing(
  { engine, q, p }: Pick<Finding, 'engine' | 'q' | 'p'>,
  ref: string,
  only?: string[],
): Promise<Using[]> {
  const refs = await engine.schemas.refsAt(q, p);
  const name = ref.startsWith(DEF) || ref.startsWith(BUILTIN) ? ref : DEF + ref;
  if (!(name in refs)) {
    throw new EngineError('not_found', `no such definition: ${ref}`);
  }
  const all = await engine.schemas.tables(q, p);
  requireTables(all, only);

  return all
    .filter((t) => !only || only.includes(t.name))
    .map((t) => ({ table: t, places: refPaths(t.raw, refs, name) }))
    .filter((u) => u.places.length)
    .sort((a, b) => (a.table.name < b.table.name ? -1 : 1));
}

// No index serves `find`: the tables are read whole.
export async function admitTables(q: Q, using: Using[], limit: number) {
  const sizes = await seq(using, (u) => versionsUpTo(q, u.table.uid, limit + 1));
  if (sizes.reduce((a, b) => a + b, 0) <= limit) {
    return;
  }
  const named = using.filter((_, i) => sizes[i]).map((u) => u.table.name);
  throw new EngineError(
    'scan_refused',
    `more than ${limit} versions in the tables that use the definition: ${named.join(', ')}; name fewer tables`,
    named.slice(0, FIRST_N).map((table) => ({ table })),
  );
}
