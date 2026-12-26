// The schema node tree, for every schema walk. A node is a position, not a model: the raw node itself (type, x-id and
// keywords are read from it), its data path (segments, '*' = array item / dictionary value; null = no data place:
// union arm, a `$defs` declaration), JSON Pointer inside its owner document, owner (the catalog ref of the document it
// sits in; absent = the schema itself), parent, edge and required. One child rule (`kids`). Read-only: an edited schema
// gets a new tree.
import { createHash, randomUUID } from 'node:crypto';
import { EngineError, type ErrorCode, type Path } from '../types/types.ts';
import { plain } from '../kit/data.ts';

type Via = 'root' | 'properties' | 'items' | 'additionalProperties' | 'oneOf' | '$defs';
type Kid = { seg: string | null; via: Via; ptr: string; node: any; set(v: unknown): void };
// site: per ref passed, its use site's x-id and the ref as written; loop: a recursive ref, not followed (its target's ptr)
export type Node = {
  schema: any;
  path: Path | null;
  ptr: string;
  owner?: string;
  site?: string[];
  parent?: Node;
  via: Via;
  required: boolean;
  loop?: string;
  use?: any; // a kind's node: the use as written
};

// Node identity: `x-id` on every node, member order `x-order` on every object (jsonb keeps no key order).
export const ID = 'x-id',
  ORDER = 'x-order';
const invalid = (why: string) => {
  throw new EngineError('invalid_data', why);
};

// The resolver core (definitions.ts): what a `$ref` names and the `x-with` binding.
export type Refs = Record<string, object>;
// key: its identity on a walk (the owner's name + a local ref, or the catalog ref; `?<hash>` when bound); doc, owner: the
// document a local ref inside it resolves in and that document's name (absent: the table's own); ptr: its place in doc.
export type Target = { key: string; schema: any; doc: any; owner?: string; ptr: string; kind?: boolean };
export const WITH = 'x-with',
  PARAM = 'x-param',
  PARAMS = 'x-params', // a definition's parameters: { properties: { <name>: { "x-slot": true } }, required? }
  SLOT = 'x-slot';
export const INDEXES = 'x-indexes'; // declared indexes (features/schema/indexes.ts)
export const LOCAL = '#/$defs/';
// The keywords of the dialect itself (each a validator ignores).
export const DIALECT = [ID, ORDER, INDEXES, WITH, PARAM, PARAMS];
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
export const isRef = (s: any) => typeof s?.$ref === 'string';
// A kind in `Refs` (features/schema/catalog.ts): a plugin's `Kind` with `check`, its arguments' validator (defaults applied).
const isKind = (found: any) => typeof found?.node === 'function';
const hashOf = (args: unknown) => createHash('sha1').update(JSON.stringify(args)).digest('hex').slice(0, 8);

export function target(s: any, doc: any, owner: string | undefined, refs: Refs): Target {
  const local = s.$ref.startsWith(LOCAL);
  const name: string = local ? s.$ref.slice(LOCAL.length) : s.$ref;
  const found = local ? doc?.$defs?.[name] : refs[name];
  if (!plain(found)) throw new EngineError('dangling_ref', `unknown $ref: ${s.$ref}`, [{ table: s.$ref }]);
  if (isKind(found)) return kindTarget(s, found);
  const t = local
    ? { key: (owner ?? '') + s.$ref, schema: found, doc, owner, ptr: `/$defs/${name}` }
    : { key: name, schema: found, doc: found, owner: name, ptr: '' };
  const missing = [found[PARAMS]?.required ?? []].flat().find((k) => !plain(s[WITH]) || !(k in s[WITH]));
  if (missing !== undefined) invalid(`x-with ${missing}: required by ${s.$ref}`);
  return s[WITH] === undefined ? t : bind(t, s[WITH]);
}

// The target with each `x-param` node of its own document replaced by the argument of that name (its x-id kept).
function bind(t: Target, args: unknown): Target {
  const schema = structuredClone(t.schema);
  const params = new Map(nodes(schema).map((n) => [n.schema[PARAM], n.schema]));
  const declared = t.schema[PARAMS]?.properties ?? {};
  for (const [k, v] of Object.entries(plain(args) ? args : { '': null })) {
    const p = Object.hasOwn(declared, k) && params.get(k);
    if (!p || !plain(v) || Object.keys(v).some((x) => !ARGS.includes(x)))
      throw new EngineError(
        'invalid_data',
        `x-with ${k}: a slot ${t.key} declares, taking a scalar schema (${ARGS.join(', ')})`,
      );
    for (const x of Object.keys(p)) if (x !== 'x-id' && x !== PARAM) delete p[x];
    Object.assign(p, v);
  }
  return { ...t, key: `${t.key}?${hashOf(args)}`, schema, doc: t.doc === t.schema ? schema : t.doc };
}

// A use of a kind: the node its arguments make, with the use's id, title and description; a member of the node gets the
// id `<the use's id>.<member>`. A `default: null` needs `null` among the node's types.
function kindTarget(use: any, kind: any): Target {
  const args = structuredClone(use[WITH] ?? {});
  if (!kind.check(args)) {
    const why = kind.check.errors.map((e: any) => `${e.instancePath || '/'} ${e.message}`).join('; ');
    invalid(`x-with of ${use.$ref}: ${why}`);
  }
  const node: any = structuredClone(kind.node(args));
  const nullable = [node.type].flat().includes('null');
  if (node.default === null && !nullable) invalid(`${use.$ref}: default null needs null among its types (nullable)`);
  for (const [member, child] of Object.entries(node.properties ?? {})) (child as any)[ID] = `${use[ID]}.${member}`;
  const own = Object.fromEntries([ID, 'title', 'description'].filter((k) => k in use).map((k) => [k, use[k]]));
  const schema = { ...node, ...own };
  return { key: `${use.$ref}?${hashOf(args)}`, schema, doc: schema, ptr: '', kind: true };
}
// `s` itself when it is no use of a kind, else the node the use stands for.
const effective = (s: any, refs?: Refs) =>
  isRef(s) && isKind(refs?.[s.$ref]) ? target(s, s, undefined, refs!).schema : s;

// The node of every array element or dictionary value of `s`.
export const each = (s: any) =>
  plain(s?.items) ? s.items : plain(s?.additionalProperties) ? s.additionalProperties : undefined;

export function kids(s: any, decl = true): Kid[] {
  // decl: with the `$defs` declarations
  if (!plain(s)) return [];
  const named = (via: 'properties' | '$defs') =>
    Object.keys(plain(s[via]) ? s[via] : {}).map((k): Kid => ({
      seg: via === 'properties' ? k : null,
      via,
      ptr: `/${via}/${k.replaceAll('~', '~0').replaceAll('/', '~1')}`,
      node: s[via][k],
      set: (v) => (s[via][k] = v),
    }));
  const out = named('properties');
  for (const via of ['items', 'additionalProperties'] as const)
    if (plain(s[via])) out.push({ seg: '*', via, ptr: `/${via}`, node: s[via], set: (v) => (s[via] = v) });
  if (Array.isArray(s.oneOf))
    s.oneOf.forEach((node: unknown, i: number) =>
      out.push({ seg: null, via: 'oneOf', ptr: `/oneOf/${i}`, node, set: (v) => (s.oneOf[i] = v) }),
    );
  return decl ? [...out, ...named('$defs')] : out;
}

// Every node of `s` in document order, as written. With `refs`, every ref is followed (`target`, above) and its
// target takes the ref's place; `$defs` are reached through their uses only. A kind's node takes its use's place as
// it is (`use`: the use): no use site, the same ptr and owner. A ref already on the walk is a leaf (`loop`):
// a local ref of the walked document itself (a recursive tree); in a definition it is refused, a catalog cycle invalid.
export function nodes(
  s: any,
  refs?: Refs,
  at: Omit<Node, 'schema'> = { path: [], ptr: '', via: 'root', required: true },
  through: string[] = [],
  doc: any = s,
): Node[] {
  if (refs && isRef(s)) {
    const t = target(s, doc, at.owner, refs);
    if (t.kind) return nodes(t.schema, refs, { ...at, use: s }, through, doc);
    if (through.includes(t.key) && !t.key.startsWith('#'))
      throw new EngineError(
        t.key.includes('#') ? 'unsupported' : 'invalid_data',
        `recursive $ref ${t.key}: only in a table's own $defs`,
      );
    if (through.includes(t.key)) return [{ schema: s, ...at, loop: t.ptr }];
    return nodes(
      t.schema,
      refs,
      { ...at, ptr: t.ptr, owner: t.owner, site: [...(at.site ?? []), s['x-id'], s.$ref] },
      [...through, t.key],
      t.doc,
    );
  }
  const me: Node = { schema: s, ...at };
  return !plain(s)
    ? []
    : [
        me,
        ...kids(s, !refs).flatMap((k) =>
          nodes(
            k.node,
            refs,
            {
              path: at.path && k.seg !== null ? [...at.path, k.seg] : null,
              ptr: at.ptr + k.ptr,
              owner: at.owner,
              site: at.site,
              parent: me,
              via: k.via,
              required: k.via !== 'properties' || (Array.isArray(s.required) && s.required.includes(k.seg)),
            },
            through,
            doc,
          ),
        ),
      ];
}

// The effective document: a copy of `doc` with every use of a kind replaced by the node it stands for.
export function expanded(doc: object, refs: Refs): any {
  const swap = (s: any): any => {
    if (isRef(s)) return effective(s, refs);
    for (const k of kids(s)) k.set(swap(k.node));
    return s;
  };
  return swap(structuredClone(doc));
}
// A copy of `s` where every use of one of `refs` has fn(its x-with) instead (refs not followed).
export function rewith(s: object, refs: string[], fn: (args: any) => unknown): any {
  const out = structuredClone(s);
  for (const n of nodes(out)) if (refs.includes(n.schema.$ref)) n.schema[WITH] = fn(n.schema[WITH] ?? {});
  return out;
}

// The types a node's value may have besides null: its `type`, or the types of its union arms.
export const typesOf = (s: any): string[] =>
  [s?.type ?? s?.oneOf?.map((a: any) => a.type)].flat().filter((t) => t !== 'null');

// Plugin form of a path: 'a', 'a.b', 'a[]', 'a[].b'.
export const format = (p: Path) => p.reduce((s, k) => (k === '*' ? `${s}[]` : s ? `${s}.${k}` : k), '');
// The segments of a field path ('a[].b' -> ['a', '*', 'b']).
export const segments = (path: string): Path => path.replaceAll('[]', '.*').split('.');

// A field of a plugin's keyword. path: 'a', 'a.b', 'a[]', 'a[].b'; keys: segments, '*' = [].
export type Field = { path: string; keys: Path; value: unknown; schema: object };

// Every node of a schema tree with a data place that carries `keyword`.
export const fields = (ns: Node[], keyword: string): Field[] =>
  ns.flatMap((n) =>
    n.path && keyword in n.schema
      ? [{ path: format(n.path), keys: n.path, value: n.schema[keyword], schema: n.schema }]
      : [],
  );

// A client's schema before it is stored as jsonb (which keeps no key order): `x-order` on every object lists the members
// it listed, then the rest as written.
export function ordered<T>(s: T): T {
  const out = structuredClone(s);
  for (const { schema: n } of nodes(out))
    if (plain(n.properties))
      n[ORDER] = [...new Set([...(Array.isArray(n[ORDER]) ? n[ORDER] : []), ...Object.keys(n.properties)])];
  return out;
}

// Whether JSON Pointer `ptr` into a schema names a node (not a keyword's value, e.g. a default).
const NODE_POINTER = /^(\/(properties|\$defs)\/[^/]+|\/(items|additionalProperties)|\/oneOf\/(\d+|-))*$/;
export const atNode = (ptr: string) => NODE_POINTER.test(ptr);

// A `$defs` name the bundle gives its own entries (a bound target's has "?", a catalog target's is its ref) is not a
// local name (listed by pointer).
const RESERVED = /\?|^(builtin|project):/;
const reservedNames = (all: Node[]) =>
  all.flatMap((n) =>
    Object.keys(n.schema.$defs ?? {})
      .filter((k) => RESERVED.test(k))
      .map((k) => `${n.ptr}/$defs/${k}`),
  );

// The written form of a document `name` saves: a `$ref` replaces its node, so beside it only these;
// a keyword of a plugin only in a built-in's document (elsewhere a kind's use stands for it); a kind's arguments fit it;
// each definition (the document, each `$defs` entry) declares in `x-params` exactly the slots it marks, and only slots.
const BESIDE_REF = ['$ref', WITH, 'title', 'description', ID, ORDER];
const OWN = [...DIALECT, 'x-definition'];
const definitionOf = (n: Node): Node => (n.via === '$defs' || !n.parent ? n : definitionOf(n.parent));
function checkWritten(all: Node[], name: string, refs?: Refs) {
  const refuse = (n: Node, why: string, code: ErrorCode = 'invalid_data') => {
    throw new EngineError(code, `${name}${n.ptr}: ${why}`, [{ table: name, ...(n.path && { path: n.path }) }]);
  };
  for (const n of all) {
    const beside = isRef(n.schema) && Object.keys(n.schema).find((k) => !BESIDE_REF.includes(k));
    if (beside) refuse(n, `${beside} beside $ref (a $ref replaces its node: only x-with, title, description)`);
    const keyword = Object.keys(n.schema).find((k) => k.startsWith('x-') && !OWN.includes(k));
    if (keyword && !name.startsWith('builtin:')) refuse(n, `${keyword}: written as a $ref to a kind (builtin:Link, …)`);
    try {
      effective(n.schema, refs);
    } catch (e) {
      refuse(n, (e as Error).message);
    }
  }
  for (const d of all.filter((n) => definitionOf(n) === n)) {
    const declared = d.schema[PARAMS]?.properties ?? {};
    const marked = all.filter((n) => PARAM in n.schema && definitionOf(n) === d);
    const undeclared = marked.find((n) => !Object.hasOwn(declared, n.schema[PARAM]));
    if (undeclared) refuse(undeclared, `x-param ${undeclared.schema[PARAM]} is not declared in x-params`);
    for (const [k, p] of Object.entries(declared)) {
      if (!(p as any)?.[SLOT])
        refuse(d, `x-params ${k}: a definition declares schema slots only ("x-slot": true)`, 'unsupported');
      if (!marked.some((n) => n.schema[PARAM] === k)) refuse(d, `x-params ${k}: no node is marked x-param ${k}`);
    }
  }
}

// Ids are issued by the engine: a document may carry only the ids of the stored document it replaces (`head`).
export function issuedIds(doc: object, head?: object) {
  const known = new Set(head ? nodes(head).map((n) => n.schema[ID]) : []);
  const foreign = nodes(doc).flatMap((n) =>
    n.schema[ID] === undefined || known.has(n.schema[ID]) ? [] : n.schema[ID],
  );
  if (foreign.length) invalid(`x-id not in the Draft schema (ids are issued by the engine): ${foreign.join(', ')}`);
}

// The kind of value a node holds, for identity by place: its `$ref`, or its types with string, number and integer as one
// (a cast converts between them); a kind's use by the node it stands for.
const CASTABLE = ['string', 'number', 'integer'];
const valueKind = (s: any) =>
  s.$ref ?? [...new Set(typesOf(s).map((t) => (CASTABLE.includes(t) ? 'scalar' : t)))].sort().join();
export const compatible = (now: object, was: object) => valueKind(now) === valueKind(was);

// A node's place relative to its parent's identity: the parent's id and the step to the node (`/properties/a`, `/items`).
const place = (n: Node) => `${n.parent?.schema[ID] ?? ''}${n.ptr.slice(n.parent?.ptr.length ?? 0)}`;

// A copy (no shared objects) with an id on every node; a whole document a save writes (`name`) checked in its written form. A node without one is the node of `head` (the Draft's document)
// at its place when that node's id is not given elsewhere and the kinds are compatible (API.md "Identity"); else it is
// new (a new id). Every stored schema has ids from its creation (createTable, createDefinition, migrate). `x-order`
// keeps the listed members that exist, then the rest in key order; in it and in `required` a name no longer a member
// names the member renamed from it.
export function identify(doc: object, head?: object, name?: string, refs?: Refs): any {
  const s = JSON.parse(JSON.stringify(doc));
  const all = nodes(s);
  const given = all.map((n) => n.schema[ID]).filter((id) => id !== undefined);
  if (new Set(given).size < given.length) invalid('an x-id is given to two nodes');
  const [reserved] = reservedNames(all);
  if (reserved) invalid(`${reserved}: a $defs name may not hold "?" or start with builtin: or project: (bundle names)`);
  if (name !== undefined) checkWritten(all, name, refs);
  const stored = new Map(head ? nodes(head).map((n) => [place(n), n.schema]) : []);
  for (const n of all) {
    const was = stored.get(place(n)); // a parent is identified before its members
    const adopts = was && !given.includes(was[ID]) && compatible(effective(n.schema, refs), effective(was, refs));
    n.schema[ID] ??= adopts ? was[ID] : randomUUID().slice(0, 8);
  }
  const byId = new Map([...stored.values()].map((n) => [n[ID], n]));
  for (const { schema: node } of all)
    if (node.properties && typeof node.properties === 'object') {
      const props = Object.keys(node.properties);
      const old = byId.get(node[ID])?.properties ?? {};
      const now = (k: string) =>
        props.includes(k) ? k : (props.find((p) => old[k] && node.properties[p][ID] === old[k][ID]) ?? k);
      node[ORDER] = [
        ...new Set([
          ...(Array.isArray(node[ORDER]) ? node[ORDER] : []).map(now).filter((k: string) => props.includes(k)),
          ...props,
        ]),
      ];
      if (Array.isArray(node.required)) node.required = node.required.map(now);
    }
  return s;
}
