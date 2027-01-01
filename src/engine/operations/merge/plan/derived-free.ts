import { isDeepStrictEqual as same } from 'node:util';
import type { Path } from '../../../foundation/types/index.ts';
import { map, plain } from '../../../foundation/row-data/index.ts';
import { CATALOG } from '../../../versioning/versions/index.ts';
import { ourRow, type Changed, type Planning, type Rules, type V } from './state.ts';

// A row without its derived values (every occurrence, also inside array items): the write recomputes them.
export function viewOf(rules: Rules, tbl: string, source: boolean): (v: V) => V {
  const dv = tbl === CATALOG ? [] : rules.derived(tbl, source);
  return (v) => v && { id: v.id, data: dv.reduce((d, k) => map(d, k.slice(0, -1), withoutKey(k)), v.data) };
}

const withoutKey = (k: Path) => (h: any) =>
  plain(h) ? Object.fromEntries(Object.entries(h).filter(([x]) => x !== k.at(-1))) : h;

export const storedView = (pl: Planning, c: Changed) => viewOf(pl.rules, c.tbl, false)(ourRow(pl, c));

// A row the target already took from the source (an earlier merge, as recorded) has that version as its base.
export const tookBefore = (pl: Planning, c: Changed) =>
  pl.history
    .get(c.uid)
    ?.map(viewOf(pl.rules, c.tbl, false))
    .some((h) => same(h, storedView(pl, c)));
