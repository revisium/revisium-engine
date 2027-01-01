import { dependencies, parse, type FormulaTree, type Read } from '@revisium/formula';
import type { Path } from '../../../../engine/foundation/types/index.ts';
import { bad } from './errors.ts';
import { placeOf } from './places.ts';

export function parsed(text: string): FormulaTree {
  const p = parse(text);
  if (!p.ok) {
    throw bad(`formula: ${p.problems[0].message}`);
  }

  return p.tree;
}

// What an expression reads; with `keys`, the place of the formula, their paths start at the row.
export function readsOf(text: string, keys?: Path): readonly Read[] {
  const found = dependencies(parsed(text), keys && placeOf(keys));

  return found.ok ? found.reads : [];
}
