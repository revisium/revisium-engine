import { plain } from '../row-data/index.ts';
import { ORDER, WITH, isRef, listedOrder } from './keywords.ts';
import { kids } from './children.ts';
import type { Refs } from './types.ts';
import { effective, nodes } from './walk.ts';

export function expanded(doc: object, refs: Refs): any {
  return withKindsExpanded(structuredClone(doc), refs);
}

function withKindsExpanded(s: any, refs: Refs): any {
  if (isRef(s)) {
    return effective(s, refs);
  }
  for (const k of kids(s)) {
    k.set(withKindsExpanded(k.node, refs));
  }
  return s;
}

export function rewith(s: object, refs: string[], fn: (args: any) => unknown): any {
  const out = structuredClone(s);
  for (const n of nodes(out)) {
    if (refs.includes(n.schema.$ref)) {
      n.schema[WITH] = fn(n.schema[WITH] ?? {});
    }
  }
  return out;
}

// jsonb keeps no key order: `x-order` keeps the order a client listed the members in.
export function ordered<T>(s: T): T {
  const out = structuredClone(s);
  for (const { schema: n } of nodes(out)) {
    if (plain(n.properties)) {
      n[ORDER] = [...new Set([...listedOrder(n), ...Object.keys(n.properties)])];
    }
  }
  return out;
}
