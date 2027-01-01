import { createHash } from 'node:crypto';
import { EngineError } from '../types/index.ts';
import { plain } from '../row-data/index.ts';
import { ID, LOCAL, PARAM, PARAMS, WITH, isRef } from './keywords.ts';
import { kids } from './children.ts';
import { invalid } from './refusals.ts';
import type { Kid, Node, Position, Refs, Target } from './types.ts';

const CONSTRAINTS = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'pattern',
  'enum',
  'minItems',
  'maxItems',
];
const ARGS = ['type', 'const', 'default', ...CONSTRAINTS];

// `through`: the targets passed on the way; `doc`: the document a local ref is read in.
type Walk = { refs?: Refs; through: string[]; doc: any };

export function nodes(s: any, refs?: Refs, at: Position = { path: [], ptr: '', via: 'root', required: true }): Node[] {
  return walk(s, at, { refs, through: [], doc: s });
}

// A place on the walk: the node as written, its position, and what its refs resolve against.
type Step = { s: any; at: Position; w: Walk };

function walk(s: any, at: Position, w: Walk): Node[] {
  const step = throughRefs({ s, at, w });
  if (Array.isArray(step)) {
    return step;
  }
  if (!plain(step.s)) {
    return [];
  }
  const me: Node = { schema: step.s, ...step.at };
  return [me, ...kids(step.s, !step.w.refs).flatMap((k) => walk(k.node, childAt(me, k), step.w))];
}

// Consecutive refs are followed in a loop: a long chain of definitions does not grow the stack.
function throughRefs(first: Step): Step | Node[] {
  let step = first;
  while (step.w.refs && isRef(step.s)) {
    const next = followRef(step);
    if (Array.isArray(next)) {
      return next;
    }
    step = next;
  }
  return step;
}

function childAt(parent: Node, k: Kid): Position {
  const { path, ptr, owner, site, schema } = parent;
  return {
    path: path && k.seg !== null ? [...path, k.seg] : null,
    ptr: ptr + k.ptr,
    owner,
    site,
    parent,
    via: k.via,
    required: k.via !== 'properties' || (Array.isArray(schema.required) && schema.required.includes(k.seg)),
  };
}

function followRef({ s, at, w }: Step): Step | Node[] {
  const t = target(s, w.doc, at.owner, w.refs!);
  if (t.kind) {
    return { s: t.schema, at: { ...at, use: s }, w };
  }
  if (w.through.includes(t.key)) {
    refuseRecursion(t.key);
    return [{ schema: s, ...at, loop: t.ptr }];
  }
  const site = [...(at.site ?? []), s[ID], s.$ref];
  return {
    s: t.schema,
    at: { ...at, ptr: t.ptr, owner: t.owner, site },
    w: { ...w, through: [...w.through, t.key], doc: t.doc },
  };
}

// A recursive local ref of the walked document itself is a leaf; one inside a definition, or a cycle of catalog refs, is
// refused.
function refuseRecursion(key: string): void {
  if (key.startsWith('#')) {
    return;
  }
  const code = key.includes('#') ? 'unsupported' : 'invalid_data';
  throw new EngineError(code, `recursive $ref ${key}: only in a table's own $defs`);
}

export function target(s: any, doc: any, owner: string | undefined, refs: Refs): Target {
  const found = lookUp(s.$ref, doc, refs);
  if (isKind(found)) {
    return kindTarget(s, found);
  }
  const t = targetOf(s.$ref, found, doc, owner);
  refuseMissingArgs(s, found);
  return s[WITH] === undefined ? t : bind(t, s[WITH]);
}

// A kind in `Refs` is a plugin's `Kind`: its `check` validates the arguments of a use.
const isKind = (found: any) => typeof found?.node === 'function';

const hashOf = (args: unknown) => createHash('sha1').update(JSON.stringify(args)).digest('hex').slice(0, 8);

export function effective(s: any, refs?: Refs): any {
  if (isRef(s) && isKind(refs?.[s.$ref])) {
    return target(s, s, undefined, refs!).schema;
  }
  return s;
}

function lookUp(ref: string, doc: any, refs: Refs): any {
  const found = ref.startsWith(LOCAL) ? doc?.$defs?.[ref.slice(LOCAL.length)] : refs[ref];
  if (!plain(found)) {
    throw new EngineError('dangling_ref', `unknown $ref: ${ref}`, [{ table: ref }]);
  }
  return found;
}

function targetOf(ref: string, found: any, doc: any, owner: string | undefined): Target {
  if (ref.startsWith(LOCAL)) {
    return { key: (owner ?? '') + ref, schema: found, doc, owner, ptr: `/$defs/${ref.slice(LOCAL.length)}` };
  }
  return { key: ref, schema: found, doc: found, owner: ref, ptr: '' };
}

function refuseMissingArgs(use: any, found: any): void {
  const missing = [found[PARAMS]?.required ?? []].flat().find((k) => !plain(use[WITH]) || !(k in use[WITH]));
  if (missing !== undefined) {
    invalid(`x-with ${missing}: required by ${use.$ref}`);
  }
}

function bind(t: Target, args: unknown): Target {
  const schema = structuredClone(t.schema);
  const params = new Map(nodes(schema).map((n) => [n.schema[PARAM], n.schema]));
  const declared = t.schema[PARAMS]?.properties ?? {};
  for (const [k, v] of Object.entries(plain(args) ? args : { '': null })) {
    fillSlot(Object.hasOwn(declared, k) && params.get(k), k, v, t.key);
  }
  return { ...t, key: `${t.key}?${hashOf(args)}`, schema, doc: t.doc === t.schema ? schema : t.doc };
}

function fillSlot(slot: any, name: string, arg: unknown, key: string): void {
  if (!slot || !plain(arg) || Object.keys(arg).some((x) => !ARGS.includes(x))) {
    throw new EngineError(
      'invalid_data',
      `x-with ${name}: a slot ${key} declares, taking a scalar schema (${ARGS.join(', ')})`,
    );
  }
  for (const x of Object.keys(slot)) {
    if (x !== ID && x !== PARAM) {
      delete slot[x];
    }
  }
  Object.assign(slot, arg);
}

// A member of a kind's node gets the id `<the use's id>.<member>`; the use's id, title and description replace the node's.
function kindTarget(use: any, kind: any): Target {
  const args = structuredClone(use[WITH] ?? {});
  if (!kind.check(args)) {
    const why = kind.check.errors.map((e: any) => `${e.instancePath || '/'} ${e.message}`).join('; ');
    invalid(`x-with of ${use.$ref}: ${why}`);
  }
  const node: any = structuredClone(kind.node(args));
  const nullable = [node.type].flat().includes('null');
  if (node.default === null && !nullable) {
    invalid(`${use.$ref}: default null needs null among its types (nullable)`);
  }
  for (const [member, child] of Object.entries(node.properties ?? {})) {
    (child as any)[ID] = `${use[ID]}.${member}`;
  }
  const own = Object.fromEntries([ID, 'title', 'description'].filter((k) => k in use).map((k) => [k, use[k]]));
  const schema = { ...node, ...own };
  return { key: `${use.$ref}?${hashOf(args)}`, schema, doc: schema, ptr: '', kind: true };
}
