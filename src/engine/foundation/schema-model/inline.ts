import { LOCAL, WITH, isRef } from './keywords.ts';
import { kids } from './children.ts';
import type { Refs, Target } from './types.ts';
import { target } from './walk.ts';

// A recursive local ref of the table's own document stays: the validator follows it into the `$defs` kept here. A
// recursive use with arguments points at its binding's entry, as in the bundle.
export function resolve(schema: object, refs: Refs, owner?: string): any {
  const out = structuredClone(schema) as any;
  const inline = (s: any, doc: any, docOwner: string | undefined, through: string[]): any => {
    if (!isRef(s)) {
      for (const k of kids(s)) {
        k.set(inline(k.node, doc, docOwner, through));
      }
      return s;
    }
    const t = target(s, doc, docOwner, refs);
    if (!through.includes(t.key)) {
      return inline(structuredClone(t.schema), t.doc, t.owner, [...through, t.key]);
    }
    if (s[WITH] !== undefined) {
      pointAtBinding(s, t);
    }
    return s;
  };
  const pointAtBinding = (s: any, t: Target) => {
    s.$ref = boundId(s, t);
    const name = s.$ref.slice(LOCAL.length);
    if (out.$defs[name]) {
      return;
    }
    // Taken before it is filled: a loop inside the binding points here too.
    out.$defs[name] = {};
    out.$defs[name] = inline(structuredClone(t.schema), t.doc, t.owner, [t.key]);
  };
  return inline(out, schema, owner, []);
}

export const boundId = (use: { $ref: string }, t: Target) => use.$ref + t.key.slice(t.key.lastIndexOf('?'));
