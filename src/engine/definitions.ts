// The one resolver. A `$ref` names a target in one of three scopes: local (`#/$defs/<name>`, in the document the ref is
// written in), project (`project:<name>`) and built-in (`builtin:<name>`, a plugin's, seeded into every project as its
// first revision). Project and built-in targets are catalog rows (catalog.ts), versioned like tables. `target` is the only
// code that reads a ref (kit/tree.ts, with `bind`: `x-with` binds the `x-param` nodes of the target's own document to scalar
// schemas, a bound target keyed by its arguments): the walker (`nodes`), the inline view (`resolve`) and the bundle go through it.
import { EngineError, type Op, type Path, type Repeat } from './contract/types.ts';
import { under } from './kit/data.ts';
import { LOCAL, WITH, format, isRef, kids, nodes, target, type Node, type Refs, type Target } from './kit/tree.ts';

export const DEFINITION = 'x-definition';
export const version = (s: any): unknown => s?.[DEFINITION]?.version;

// The inline view: every ref replaced by its target (arguments applied), also inside targets. A recursive local ref of the
// table's own document stays: the validator follows it into the `$defs` kept here (resolved too). A recursive use with
// arguments points at its binding's entry, as in the bundle.
export function resolve(schema: object, refs: Refs, owner?: string): any {
  const out = structuredClone(schema) as any;
  const inline = (s: any, doc: any, docOwner: string | undefined, through: string[]): any => {
    if (!isRef(s)) {
      for (const k of kids(s)) k.set(inline(k.node, doc, docOwner, through));
      return s;
    }
    const t = target(s, doc, docOwner, refs);
    if (!through.includes(t.key)) return inline(structuredClone(t.schema), t.doc, t.owner, [...through, t.key]);
    if (s[WITH] !== undefined) pointAtBinding(s, t);
    return s;
  };
  const pointAtBinding = (s: any, t: Target) => {
    s.$ref = boundId(s, t);
    const name = s.$ref.slice(LOCAL.length);
    if (out.$defs[name]) return;
    out.$defs[name] = {}; // taken: a loop inside the binding points here too
    out.$defs[name] = inline(structuredClone(t.schema), t.doc, t.owner, [t.key]);
  };
  return inline(out, schema, owner, []);
}

// Where a use with arguments points in the bundle: an entry of its own binding.
const boundId = (use: { $ref: string }, t: Target) => use.$ref + t.key.slice(t.key.lastIndexOf('?'));

// The bundle: the document as read plus every catalog target it reaches (also through targets) as an entry of `$defs`
// whose `$id` is the ref, so a plain validator needs nothing else. A ref stays as written, except a use with arguments:
// it points at an entry of its own binding (`<ref>?<hash>`: the bound target; a local one in the `$defs` of its own
// document), without its `x-with`.
export function bundle(root: object, refs: Refs): any {
  const entries: Record<string, any> = {};
  const doc = (d: any, owner?: string) => {
    visit(d, d, structuredClone(d), owner);
    return d;
  };
  const visit = (s: any, d: any, src: any, owner?: string) => {
    for (const { schema: n } of nodes(s)) {
      if (!isRef(n)) continue;
      const t = target(n, src, owner, refs);
      const id = n[WITH] === undefined ? n.$ref : boundId(n, t);
      if (id.startsWith(LOCAL)) bindLocal(d, src, owner, n.$ref, id, t.schema);
      else if (!(id in entries)) {
        entries[id] = { ...structuredClone(t.schema), $id: id };
        doc(entries[id], t.owner);
      }
      n.$ref = id;
      delete n[WITH]; // bound in its entry
    }
  };
  // A local use with arguments: its binding, once, in the `$defs` of its own document.
  const bindLocal = (d: any, src: any, owner: string | undefined, ref: string, id: string, schema: object) => {
    const name = id.slice(LOCAL.length);
    const unbound = id !== ref && !d.$defs[name];
    if (!unbound) return;
    d.$defs[name] = structuredClone(schema);
    visit(d.$defs[name], d, src, owner);
  };
  const out = doc(structuredClone(root));
  return { ...out, $defs: { ...out.$defs, ...entries } };
}

// Catalog refs a document holds itself (not through its targets).
export const refsIn = (s: object): string[] =>
  nodes(s).flatMap((n) => (isRef(n.schema) && !n.schema.$ref.startsWith('#') ? [n.schema.$ref] : []));

// The data paths ('*' = every array element or dictionary value) of the nodes of `s` that `is` takes, refs followed. Not
// inside a union arm: migration ops do not reach there. A recursive local ref (`loop`) repeats the use of its target above
// it one step below, at any depth: a place under such a use repeats (`under`: that use's path length, `every`: the steps).
export type At = { path: Path } & Repeat;
export function places(s: object, refs: Refs, is: (n: Node) => boolean): At[] {
  const all = nodes(s, refs);
  const useOf = (n: Node, loop: string): Path | null | undefined =>
    n.parent?.ptr === loop ? n.parent.path : n.parent && useOf(n.parent, loop);
  const steps = all.flatMap((n) => {
    const from = n.loop && n.path && useOf(n, n.loop);
    return from ? [{ from, step: n.path!.slice(from.length) }] : [];
  });
  const at = (path: Path): At => {
    const over = steps.filter((r) => under(path, r.from));
    if (over.some((r) => r.from.length !== over[0].from.length))
      throw new EngineError('unsupported', `${format(path)} sits in two nested recursions: not migrated`);
    return over.length ? { path, under: over[0].from.length, every: over.map((r) => r.step) } : { path };
  };
  return all.flatMap((n) => (is(n) && n.path ? [at(n.path)] : []));
}

// Where the schema uses catalog ref `name` or kind `name`, also through other refs.
export const refPaths = (s: object, refs: Refs, name: string): At[] =>
  places(s, refs, (n) => (n.owner === name && n.ptr === '') || n.use?.$ref === name);

// A definition op placed at one place that uses the definition: the same op on that table's rows. A move of a field a
// recursion steps through is refused (each step is taken as the data holds it before the op: there it moved).
export function placed(o: Op, at: At): Op {
  const movesStep = o.op === 'move' && at.every?.some((s) => under(s, [...at.path, ...o.to].slice(at.under)));
  if (movesStep) throw new EngineError('unsupported', `${format(o.to)} holds a recursion: it cannot be moved`);
  const to = o.op === 'move' ? { to: [...at.path, ...o.to] } : {};
  return { ...o, ...at, path: [...at.path, ...o.path], ...to } as Op;
}
