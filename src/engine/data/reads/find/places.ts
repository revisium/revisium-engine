import type { Path } from '../../../foundation/types/types.ts';
import { plain } from '../../../foundation/kit/data.ts';
import type { At as Place } from '../../../foundation/schema-model/definitions.ts';

// The values at a place of a row, with their paths: '*' takes every array item or dictionary value; a place under a
// recursion (`under`: the length of the recursive use's path, `every`: its steps) is found again a step deeper, at any
// depth.
export function valuesAt(data: unknown, { path, under = path.length, every = [] }: Place): [Path, unknown][] {
  const follow = (start: [Path, unknown][], segments: Path) =>
    segments.reduce((xs, k) => xs.flatMap(([at, x]) => step(at, x, k)), start);
  const levels = (xs: [Path, unknown][]): [Path, unknown][] =>
    xs.length ? [...xs, ...levels(every.flatMap((s) => follow(xs, s)))] : [];

  return follow(levels(follow([[[], data]], path.slice(0, under))), path.slice(under));
}

function step(at: Path, x: unknown, k: string): [Path, unknown][] {
  if (k !== '*') {
    return plain(x) && k in x ? [[[...at, k], x[k]]] : [];
  }

  return membersOf(x).map(([key, v]) => [[...at, key], v]);
}

function membersOf(x: unknown): (readonly [string, unknown])[] {
  if (Array.isArray(x)) {
    return x.map((v, i) => [String(i), v] as const);
  }

  return plain(x) ? Object.entries(x) : [];
}

// Segment by segment, array indexes as numbers, a path before the paths below it.
export function comparePaths(a: Path, b: Path): number {
  const i = a.findIndex((k, j) => k !== b[j]);
  if (i < 0 || i >= b.length) {
    return a.length - b.length;
  }
  if (/^\d+$/.test(a[i]) && /^\d+$/.test(b[i])) {
    return Number(a[i]) - Number(b[i]);
  }

  return a[i] < b[i] ? -1 : 1;
}
