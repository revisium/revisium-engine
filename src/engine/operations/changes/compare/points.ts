import { isDeepStrictEqual as same } from 'node:util';
import type { Path } from '../../../foundation/types/index.ts';
import { plain } from '../../../foundation/row-data/index.ts';

export type Place = { path: Path; before?: unknown; after?: unknown };

const nested = (x: unknown): boolean => plain(x) || Array.isArray(x);

export const valueAt = (x: any, p: Path) => p.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), x);

// Objects by key, arrays by position; a `unit` is one place, and absent differs from null.
export function points(a: any, b: any, unit: (p: Path) => boolean, p: Path = []): Place[] {
  if (same(a, b)) {
    return [];
  }

  const byKey = nested(a) && nested(b) && Array.isArray(a) === Array.isArray(b) && !unit(p);
  if (!byKey) {
    return [placeOf(p, a, b)];
  }

  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(Array.isArray(a) ? () => 0 : undefined);
  return keys.flatMap((k) => points(a[k], b[k], unit, [...p, k]));
}

function placeOf(path: Path, before: unknown, after: unknown): Place {
  const place: Place = { path };
  if (before !== undefined) {
    place.before = before;
  }

  if (after !== undefined) {
    place.after = after;
  }

  return place;
}
