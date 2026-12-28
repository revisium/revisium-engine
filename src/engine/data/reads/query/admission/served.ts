import type { Sql } from 'sql-template-tag';
import type { Q } from '../../../../foundation/db/index.ts';
import { indexStates, specsOfTable, type Spec } from '../../../indexes/index.ts';
import { impliedBounds } from '../../store/bounds.ts';
import type { Uses } from '../../types.ts';
import type { Queried, Request } from '../types.ts';
import { isBig } from './big.ts';
import { entryOf, neededIndex, refuse, serves, type Need } from './need.ts';

type State = Awaited<ReturnType<typeof indexStates>>[number];

// A big table serves a query only through a ready index, else `scan_refused`; a served query gets the bounds the
// index implies beside the library's conditions, never instead of them.
export async function served(
  q: Q,
  engine: Pick<Uses, 'edges' | 'scanLimit'>,
  table: Queried,
  query: Request,
): Promise<Sql | undefined> {
  const specs = specsOfTable(engine.edges, table.schema);
  if (!(await isBig(q, table.uid, engine.scanLimit))) {
    return undefined;
  }
  const need = neededIndex(table.schema, query);
  if (!need) {
    return undefined;
  }
  await requireReady(
    q,
    table.uid,
    specs.filter((s) => serves(s, need)),
    need,
  );
  const keyed = (c: Need['eq'][number]) => ({ key: need.spec.fields.find((f) => f.path === c.path)!, cond: c });

  return impliedBounds(need.eq.map(keyed), need.range.map(keyed));
}

// A ready entry serves; else the first one named, with its state.
async function requireReady(q: Q, tbl: string, found: Spec[], need: Need) {
  const all = await indexStates(q, tbl, found);
  const st = all.find((x) => x.state === 'ready') ?? all[0];
  if (st?.state !== 'ready') {
    refuse(`needs index ${entryOf(found[all.indexOf(st!)] ?? need.spec)}: ${stateOf(st)}`);
  }
}

function stateOf(st: State | undefined): string {
  if (!st) {
    return 'not declared';
  }
  if (st.state === 'building') {
    return `building (job ${st.job})`;
  }

  return st.state;
}
