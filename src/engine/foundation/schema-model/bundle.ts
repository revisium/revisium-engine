import { LOCAL, WITH, isRef } from './keywords.ts';
import { boundId } from './inline.ts';
import type { Refs } from './types.ts';
import { nodes, target } from './walk.ts';

type Bundling = { refs: Refs; entries: Record<string, any> };

// A document in the bundle: `out` is written, `src` is its copy as read (its local refs resolve there), `owner` its name.
type Doc = { out: any; src: any; owner?: string };

export function bundle(root: object, refs: Refs): any {
  const b: Bundling = { refs, entries: {} };
  const out = visitDocument(b, structuredClone(root));
  return { ...out, $defs: { ...out.$defs, ...b.entries } };
}

function visitDocument(b: Bundling, out: any, owner?: string): any {
  visit(b, out, { out, src: structuredClone(out), owner });
  return out;
}

function visit(b: Bundling, s: any, d: Doc): void {
  for (const { schema: n } of nodes(s)) {
    if (isRef(n)) {
      pointAtEntry(b, n, d);
    }
  }
}

function pointAtEntry(b: Bundling, use: any, d: Doc): void {
  const t = target(use, d.src, d.owner, b.refs);
  const id = use[WITH] === undefined ? use.$ref : boundId(use, t);
  if (id.startsWith(LOCAL)) {
    if (id !== use.$ref) {
      bindLocal(b, d, id, t.schema);
    }
  } else if (!(id in b.entries)) {
    b.entries[id] = { ...structuredClone(t.schema), $id: id };
    visitDocument(b, b.entries[id], t.owner);
  }
  use.$ref = id;
  delete use[WITH];
}

// A local use with arguments: its binding, once, in the `$defs` of its own document.
function bindLocal(b: Bundling, d: Doc, id: string, schema: object): void {
  const name = id.slice(LOCAL.length);
  if (d.out.$defs[name]) {
    return;
  }
  d.out.$defs[name] = structuredClone(schema);
  visit(b, d.out.$defs[name], d);
}
