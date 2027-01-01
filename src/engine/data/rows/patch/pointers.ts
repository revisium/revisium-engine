import { map } from '../../../foundation/row-data/index.ts';

// A pointer's schema path: an array index or '-' is '*' (an object key that is a number too: a limit, its value is not
// encoded).
export const keysOf = (ptr: string) =>
  ptr
    .split('/')
    .slice(1)
    .map((k) => (/^(\d+|-)$/.test(k) ? '*' : k.replaceAll('~1', '/').replaceAll('~0', '~')));

// Whether `d` holds a value at path `k` ('*': any item).
export const holds = (d: unknown, k: string[]) => {
  let n = false;
  map(d, k, (v) => ((n ||= v != null), v));
  return n;
};

// A row holding only `v` at `k`.
export const skeleton = (k: string[], v: unknown) =>
  k.reduceRight((x: unknown, s) => (s === '*' ? [x] : { [s]: x }), v);

// The value of `d` at `k`, the first item of each array.
export const valueAt = (d: any, k: string[]) => k.reduce((x, s) => x?.[s === '*' ? 0 : s], d);
