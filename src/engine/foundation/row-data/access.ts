import { isDeepStrictEqual as same } from 'node:util';
import type { Path } from '../types/index.ts';

export const EMPTY: Record<string, unknown> = { string: '', number: 0, integer: 0, boolean: false, array: [] };

export const plain = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);

export const get = (x: unknown, p: Path): any => p.reduce((o: any, k) => (plain(o) ? o[k] : undefined), x);

export const set = (x: any, [k, ...rest]: Path, v: unknown): any => ({
  ...x,
  [k]: rest.length ? set(x?.[k], rest, v) : v,
});

// `at` is the concrete path of the place `fn` is given.
export function map(x: any, [k, ...rest]: Path, fn: (v: any, at: Path) => unknown, at: Path = []): any {
  if (k === undefined) {
    return fn(x, at);
  }
  if (k === '*') {
    return Array.isArray(x) ? x.map((e, i) => map(e, rest, fn, [...at, String(i)])) : x;
  }
  if (plain(x) && k in x) {
    return { ...x, [k]: map(x[k], rest, fn, [...at, k]) };
  }
  return x;
}

export function graft(to: any, from: any, [k, ...rest]: Path): any {
  const { [k]: _, ...others } = plain(to) ? to : {};
  const v = rest.length ? graft(to?.[k], from?.[k], rest) : from?.[k];
  return v === undefined ? others : { ...others, [k]: v };
}

export function changed(a: unknown, b: unknown, stop = (_: Path) => false, at: Path = []): Path[] {
  if (plain(a) && plain(b) && !stop(at)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return keys.flatMap((k) => changed(a[k], b[k], stop, [...at, k]));
  }
  if (same(a, b)) {
    return [];
  }
  return [at];
}
