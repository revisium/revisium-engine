import { isDeepStrictEqual as same } from 'node:util';
import { plain } from '../../../foundation/row-data/index.ts';
import type { V } from './state.ts';

export type Three<T> = { base: T; our: T; their: T };

// `byKey(path)`: objects at `path` merge key by key; `decide(path)`: a conflict there, true when resolved by theirs.
export type Deciding = { byKey: (path: string[]) => boolean; decide: (path?: string[]) => boolean };

// A row: unchanged on one side takes the other; removed on one side and changed on the other is decided; else the id and
// the data merge. `dropsMine`: the source removed a table where the target added or changed rows.
export function mergeVersions(m: Deciding, v: Three<V>, dropsMine: boolean): V {
  const { base: b, our: o, their: t } = v;
  if (same(o, t) || same(t, b)) {
    return o;
  }

  if (same(o, b) && !dropsMine) {
    return t;
  }

  if (!o || !t || !b) {
    return m.decide() ? t : o;
  }

  return {
    id: mergeId(m, { base: b.id, our: o.id, their: t.id }),
    data: mergeValue(m, { base: b.data, our: o.data, their: t.data }),
  };
}

// A rename on one side wins; two different renames are decided.
export function mergeId(m: Deciding, v: Three<string>): string {
  if (v.our === v.their || v.their === v.base) {
    return v.our;
  }

  if (v.our === v.base) {
    return v.their;
  }

  return m.decide() ? v.their : v.our;
}

// Per field: unchanged on one side takes the other; objects merge by key; else decided.
export function mergeValue(m: Deciding, v: Three<any>, path: string[] = []): any {
  if (same(v.our, v.their) || same(v.their, v.base)) {
    return v.our;
  }

  if (same(v.our, v.base)) {
    return v.their;
  }

  if ([v.base, v.our, v.their].every(plain) && m.byKey(path)) {
    return mergeByKey(m, v, path);
  }

  return m.decide(path) ? v.their : v.our;
}

function mergeByKey(m: Deciding, v: Three<any>, path: string[]) {
  const keys = [...new Set([...Object.keys(v.our), ...Object.keys(v.their)])];
  return Object.fromEntries(
    keys
      .map((k) => [k, mergeValue(m, { base: v.base[k], our: v.our[k], their: v.their[k] }, [...path, k])])
      .filter(([, x]) => x !== undefined),
  );
}
