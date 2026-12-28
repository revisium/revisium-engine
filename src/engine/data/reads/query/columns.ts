import { EngineError } from '../../../foundation/types/types.ts';
import { plain } from '../../../foundation/kit/data.ts';
import { nodes } from '../../../foundation/schema-model/tree.ts';
import { COLUMN, SYS, columnOf } from '../../../foundation/schema-model/stored.ts';
import { TIMES } from '../../../versioning/keys/index.ts';
import { LOGIC, pathSegments } from './language.ts';

const COMPARE = ['equals', 'not', 'gt', 'gte', 'lt', 'lte'];

const asColumn = (k: string) => (TIMES.includes(k) ? COLUMN[k] : k);

// A condition on a system field becomes an AND clause on its column beside the object's other keys, never a renamed
// key: `id = A and slug = B` keeps both.
export function columned(schema: any, w: any): any {
  if (Array.isArray(w)) {
    return w.map((x) => columned(schema, x));
  }
  if (!plain(w)) {
    return w;
  }
  const out = Object.fromEntries(
    Object.entries(w).map(([k, x]) => [asColumn(k), LOGIC.includes(k) ? columned(schema, x) : x]),
  );
  const { path, ...ops } = w.data ?? {};
  const keys = pathSegments(path);
  const along = keys.map((_, i) => keys.slice(0, i + 1).reduce((s, k) => s?.properties?.[k], schema));
  if (keys.length && holdsOrIsInsideSystemField(along)) {
    throw new EngineError('unsupported', `query: ${keys.join('.')} holds or is inside a system field`);
  }
  const column = columnOf(along.at(-1));
  if (!column) {
    return out;
  }
  if (Object.keys(ops).some((o) => !COMPARE.includes(o))) {
    throw new EngineError('unsupported', `query: a system field takes ${COMPARE.join(', ')}`);
  }
  delete out.data;

  return { ...out, AND: [...[out.AND ?? []].flat(), { [column]: ops }] };
}

// Its stored JSON lacks them.
function holdsOrIsInsideSystemField(along: any[]): boolean {
  const last = along.at(-1) ?? {};
  if (along.slice(0, -1).some((s) => SYS in (s ?? {}))) {
    return true;
  }

  return !(SYS in last) && nodes(last).some((n) => SYS in n.schema);
}
