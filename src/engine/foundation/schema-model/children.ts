import { plain, pointer } from '../row-data/index.ts';
import type { Kid } from './types.ts';

const NAMED_CHILD = String.raw`/(?:properties|\$defs)/[^/]+`;
const ONLY_CHILD = '/(?:items|additionalProperties)';
const UNION_ARM = String.raw`/oneOf/(?:\d+|-)`;
const NODE_POINTER = new RegExp(`^(?:${NAMED_CHILD}|${ONLY_CHILD}|${UNION_ARM})*$`);

export const atNode = (ptr: string) => NODE_POINTER.test(ptr);

export function each(s: any): any {
  if (plain(s?.items)) {
    return s.items;
  }
  if (plain(s?.additionalProperties)) {
    return s.additionalProperties;
  }
  return undefined;
}

export function kids(s: any, withDeclarations = true): Kid[] {
  if (!plain(s)) {
    return [];
  }
  const out = named(s, 'properties');
  for (const via of ['items', 'additionalProperties'] as const) {
    if (plain(s[via])) {
      out.push({ seg: '*', via, ptr: `/${via}`, node: s[via], set: (v) => (s[via] = v) });
    }
  }
  if (Array.isArray(s.oneOf)) {
    s.oneOf.forEach((node: unknown, i: number) =>
      out.push({ seg: null, via: 'oneOf', ptr: `/oneOf/${i}`, node, set: (v) => (s.oneOf[i] = v) }),
    );
  }
  return withDeclarations ? [...out, ...named(s, '$defs')] : out;
}

function named(s: any, via: 'properties' | '$defs'): Kid[] {
  return Object.keys(plain(s[via]) ? s[via] : {}).map((k) => ({
    seg: via === 'properties' ? k : null,
    via,
    ptr: `/${via}${pointer([k])}`,
    node: s[via][k],
    set: (v: unknown) => (s[via][k] = v),
  }));
}
