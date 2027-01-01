import { isDeepStrictEqual as same } from 'node:util';
import { pathText, placeSteps, type PathStep } from '@revisium/formula';
import type { Path } from '../../../../engine/foundation/types/index.ts';
import type { Node } from '../../../contract.ts';

// A field's keys (`*` for every item) as the library's steps and place (`lines[*].amount`), and a place back as keys.
// An entry (`lines[0]`) is no node's key.
export function stepsOf(keys: Path): PathStep[] {
  return keys.map((k): PathStep => (k === '*' ? { kind: 'each' } : { kind: 'field', name: k }));
}

export function placeOf(keys: Path): string {
  return pathText(stepsOf(keys));
}

// The steps of a place; none for what is no place.
export function stepsAt(place: string): PathStep[] {
  return placeSteps(place) ?? [];
}

export function keysOf(place: string): (string | null)[] | undefined {
  return placeSteps(place)?.map(keyOfStep);
}

function keyOfStep(step: PathStep): string | null {
  if (step.kind === 'field') {
    return step.name;
  }
  if (step.kind === 'each') {
    return '*';
  }

  return null;
}

// The base's form of a path: a[].b
export function pathOf(keys: Path): string {
  return keys
    .map((k) => (k === '*' ? '[]' : `.${k}`))
    .join('')
    .slice(1);
}

export function nodeAt(nodes: Node[], place: string): Node | undefined {
  const keys = keysOf(place);
  if (!keys) {
    return undefined;
  }

  return nodes.find((n) => n.path && same(n.path, keys));
}

// Steps `inner` lead to field `outer` or into it; the row itself (no steps) is no field. A field named `*` is not an item.
export function within(inner: readonly PathStep[], outer: readonly PathStep[]): boolean {
  return outer.length > 0 && outer.length <= inner.length && outer.every((step, i) => same(step, inner[i]));
}

export function overlap(a: readonly PathStep[], b: readonly PathStep[]): boolean {
  return within(a, b) || within(b, a);
}
