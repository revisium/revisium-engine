import { LOCAL, WITH, isRef } from './keywords.ts';
import { boundId } from './inline.ts';
import type { Node, Refs } from './types.ts';
import { nodes, target } from './walk.ts';

type Bundling = { refs: Refs; entries: Record<string, any> };

// A document in the bundle: `out` is written, `src` is its copy as read (its local refs resolve there), `owner` its name.
type Doc = { out: any; src: any; owner?: string };

// The nodes of a part of a document still to visit.
type Frame = { ns: Node[]; next: number; d: Doc };

export function bundle(root: object, refs: Refs): any {
  const b: Bundling = { refs, entries: {} };
  const out: any = structuredClone(root);
  visitDepthFirst(b, documentFrame(out));
  return { ...out, $defs: { ...out.$defs, ...b.entries } };
}

function documentFrame(out: any, owner?: string): Frame {
  return frameOf(out, { out, src: structuredClone(out), owner });
}

function frameOf(s: any, d: Doc): Frame {
  return { ns: nodes(s), next: 0, d };
}

// An explicit stack, so a long chain of definitions does not grow the call stack: a target found is visited whole
// before the rest of the document that reaches it, as a recursive walk would.
function visitDepthFirst(b: Bundling, first: Frame): void {
  const stack = [first];
  while (stack.length) {
    const f = stack.at(-1)!;
    if (f.next === f.ns.length) {
      stack.pop();
      continue;
    }
    const n = f.ns[f.next++].schema;
    const found = isRef(n) ? pointAtEntry(b, n, f.d) : undefined;
    if (found) {
      stack.push(found);
    }
  }
}

// The use points at its entry; a target the bundle did not hold yet is returned to be visited.
function pointAtEntry(b: Bundling, use: any, d: Doc): Frame | undefined {
  const t = target(use, d.src, d.owner, b.refs);
  const id = use[WITH] === undefined ? use.$ref : boundId(use, t);
  let found: Frame | undefined;
  if (id.startsWith(LOCAL)) {
    found = id === use.$ref ? undefined : bindLocal(d, id, t.schema);
  } else if (!(id in b.entries)) {
    b.entries[id] = { ...structuredClone(t.schema), $id: id };
    found = documentFrame(b.entries[id], t.owner);
  }
  use.$ref = id;
  delete use[WITH];
  return found;
}

// A local use with arguments: its binding, once, in the `$defs` of its own document.
function bindLocal(d: Doc, id: string, schema: object): Frame | undefined {
  const name = id.slice(LOCAL.length);
  if (d.out.$defs[name]) {
    return undefined;
  }
  d.out.$defs[name] = structuredClone(schema);
  return frameOf(d.out.$defs[name], d);
}
