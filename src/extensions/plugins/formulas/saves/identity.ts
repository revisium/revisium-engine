import type { PathStep } from '@revisium/formula';
import type { Path } from '../../../../engine/foundation/types/index.ts';
import type { Node } from '../../../contract.ts';
import { ID } from '../model/kind.ts';
import { readsOf } from '../model/language.ts';
import { stepsAt, stepsOf, within } from '../model/places.ts';

// What each read of a formula reaches: the x-ids from the deepest node of the tree on its place up to the row, and the
// rest of the place (beyond a link).
export function identity(nodes: Node[], keys: Path, text: string): string {
  return JSON.stringify(readsOf(text, keys).map(({ place = '' }) => reached(nodes, stepsAt(place))));
}

function reached(nodes: Node[], steps: readonly PathStep[]): unknown[] {
  const n = deepest(nodes, steps);

  return [...idsUp(n), steps.slice(n?.path?.length ?? 0)];
}

function deepest(nodes: Node[], steps: readonly PathStep[]): Node | undefined {
  return nodes
    .filter((n) => n.path?.length && within(steps, stepsOf(n.path)))
    .sort((a, b) => b.path!.length - a.path!.length)[0];
}

function idsUp(n: Node | undefined): unknown[] {
  if (!n?.path?.length) {
    return [];
  }

  return [...idsUp(n.parent), n.schema[ID]];
}
