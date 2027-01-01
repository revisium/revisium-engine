import type { Path } from '../../foundation/types/index.ts';
import { get, map } from '../../foundation/row-data/index.ts';

export type Holds = (v: any) => boolean;

// `data` as the removal of the rows `holds` names leaves it at edge `f`: clear sets the reference to null, remove-item
// drops the array item holding it.
export const repair = (holds: Holds) => (data: unknown, f: { on: string; keys: Path }) => {
  if (f.on === 'clear') {
    return map(data, f.keys, (v) => (holds(v) ? null : v));
  }

  return withoutHoldingItems(data, f.keys, holds);
};

function withoutHoldingItems(data: unknown, keys: Path, holds: Holds) {
  const item = keys.lastIndexOf('*');
  const inItem = keys.slice(item + 1);
  return map(data, keys.slice(0, item), (a) => (Array.isArray(a) ? a.filter((x) => !holds(get(x, inItem))) : a));
}
