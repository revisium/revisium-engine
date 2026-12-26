// The ops front of a migration: `editSchema` edits a schema by ops; `plan` gives per changed table or definition the
// target schema as written and the ops on the table's rows (the job, features/migration/job.ts, runs them).
import { isDeepStrictEqual as same } from 'node:util';
import { EngineError, type LogOp, type Op, type Path } from '../../foundation/types/types.ts';
import { defId, kindOf, objectRoot } from '../../data/tables/catalog.ts';
import { placed, refPaths, resolve } from '../../foundation/schema-model/definitions.ts';
import {
  ID,
  each as eachOf,
  identify,
  isRef,
  nodes,
  target as refTarget,
  type Refs,
} from '../../foundation/schema-model/tree.ts';
import { EMPTY, pathChecked } from '../../foundation/kit/data.ts';
import type { Stored } from '../../foundation/db/index.ts';

type S = { type?: unknown; properties?: Record<string, S>; required?: string[]; oneOf?: S[]; [k: string]: unknown };

const noRef = (s: S, p: Path) => {
  if (s.$ref) throw new EngineError('unsupported', `path into a $ref, change the definition instead: ${p.join('.')}`);
};

// The value an added required field gets in existing rows: its `default`, else the empty value of its type (`doc`: the
// document a ref in it resolves in).
export const empty = (s: any, refs: Refs, doc: object): unknown =>
  'default' in s
    ? s.default
    : isRef(s)
      ? ((t) => empty(t.schema, refs, t.doc))(refTarget(s, doc, undefined, refs))
      : s.oneOf
        ? empty(s.oneOf[0], refs, doc)
        : (s.const ??
          s.enum?.[0] ??
          ([s.type].flat()[0] === 'object'
            ? Object.fromEntries((s.required ?? []).map((k: string) => [k, empty(s.properties?.[k] ?? {}, refs, doc)]))
            : (EMPTY[[s.type].flat()[0]] ?? null)));

const noField = (p: Path) => new EngineError('not_found', `no such field: ${p.join('.')}`);

// '*' = the items of an array or the values of a dictionary.
const each = (s: S, p: Path): S => {
  if (!eachOf(s)) throw new EngineError('not_found', `not an array or dictionary: ${p.join('.')}`);
  return eachOf(s);
};

function parentOf(s: S, p: Path, create: boolean, required = false): S {
  for (const key of p.slice(0, -1)) {
    noRef(s, p);
    if (key === '*') {
      s = each(s, p);
      continue;
    }
    if (!s.properties?.[key] && !create) throw noField(p);
    s.properties ??= {};
    if (!s.properties[key]) {
      s.properties[key] = { type: 'object', additionalProperties: false, required: [], properties: {} };
      if (required) (s.required ??= []).push(key);
    }
    s = s.properties[key];
  }
  noRef(s, p);
  return s;
}

function take(s: S, p: Path): [S, boolean] {
  const parent = parentOf(s, p, false);
  const key = p[p.length - 1];
  const prop = parent.properties?.[key];
  if (!prop) throw noField(p);
  delete parent.properties![key];
  const required = parent.required?.includes(key) ?? false;
  parent.required = parent.required?.filter((k) => k !== key);
  return [prop, required];
}

function place(s: S, p: Path, prop: S, required: boolean) {
  const parent = parentOf(s, p, true, required);
  const key = p[p.length - 1];
  (parent.properties ??= {})[key] = prop;
  if (required) (parent.required ??= []).push(key);
}

// A cast changes a JSON type only: onto a system field, a file or any other schema it is not an op (a document save).
const isCast = (op: Op) => op.op === 'cast' && ['number', 'string'].includes(op.to);
const castType = (type: unknown, to: string) => (Array.isArray(type) ? type.map((t) => (t === 'null' ? t : to)) : to);

// The node at `p` (a field, or '*' = items / dictionary values; it may be a `$ref`), edited in place.
function nodeAt(s: S, p: Path): any {
  const parent = parentOf(s, p, false);
  const key = p[p.length - 1];
  const node = key === '*' ? each(parent, p) : parent.properties?.[key];
  if (!node) throw noField(p);
  return node;
}

// The node a cast at `p` changes: the field's own, or at a kind's use the slot holding its type (`typeSlot`; none: refused).
function castNode(s: S, p: Path, refs: Refs) {
  const n = nodeAt(s, p);
  if (!isRef(n)) return n;
  const slot = (refs[n.$ref] as { typeSlot?: string })?.typeSlot;
  if (!slot) throw new EngineError('unsupported', `${n.$ref} has no type to cast: ${p.join('.')}`);
  return n['x-with'][slot];
}

// Added and moved fields keep the Revisium convention: added = required, moved = as required as before. Each op gets
// the id of the node it acts on (an added subtree gets its ids here).
function editSchema(schema: object, ops: Op[], refs: Refs): object {
  const s = structuredClone(schema) as S;
  for (const op of ops) {
    if (op.op === 'add') op.schema = identify(op.schema);
    op.id = (op.op === 'add' ? (op.schema as S)[ID] : nodeAt(s, op.path)[ID]) as string;
    if (op.op === 'add') place(s, op.path, op.schema as S, true);
    else if (op.op === 'remove') take(s, op.path);
    else if (op.op === 'move') place(s, op.to, ...take(s, op.path));
    else if (isCast(op)) {
      // a cast in place: a default becomes the empty value of the new type
      const n = castNode(s, op.path, refs);
      Object.assign(n, { type: castType(n.type, op.to) }, 'default' in n ? { default: EMPTY[op.to] } : {});
    } else
      throw new EngineError('unsupported', `only add, remove, move, cast to number or string: ${op.path.join('.')}`);
  }
  return s;
}

// Per table or definition a migration changes: the target schema as written, the ops on the table's rows in
// order (none for a definition) with the index of the input op each came from, the ops plugins see.
export type Target = { name: string; uid: string; schema: object; ops: LogOp[]; rows: LogOp[]; src: number[] }; // rows: + conversions
export type Front = (cat: Stored[]) => { ops: Op[]; targets: Target[] };

// The ops front. Ops per target (a table or `project:<name>`); a definition's ops also go to the rows of every table, at
// every place that uses it (the table's schema keeps its ref). `docs`: target schemas given whole (document.ts), their
// ops derived; a table using a definition given whole is migrated (its rows validated) even without ops; a document as
// stored touches nothing.
export function plan(
  cat: Stored[],
  input: Op[],
  refsOf: (cat: Stored[]) => Refs,
  docs: Record<string, object> = {},
): Target[] {
  const ops = input.map((o) => ({ ...o }));
  // a move stays in its array item or dictionary value: neither out of one nor into one
  const elementOf = (p: Path) => String(p.slice(0, p.lastIndexOf('*') + 1));
  for (const o of ops) [o.path, o.op === 'move' ? o.to : []].forEach(pathChecked);
  for (const o of ops)
    if (o.op === 'move' && elementOf(o.path) !== elementOf(o.to))
      throw new EngineError('unsupported', `a move out of or into an array element: ${o.path.join('.')}`);
  const target = (o: Op) => (o.definition !== undefined ? defId(o.definition) : o.table);
  const own = (id: string) => ops.filter((o) => target(o) === id);
  const kinds = refsOf(cat);
  const edited = cat.map((r) => ({
    ...r,
    data: {
      schema:
        docs[r.id] ??
        (own(r.id).length
          ? identify(editSchema(r.data.schema, own(r.id), kinds), r.data.schema, r.id, kinds)
          : r.data.schema),
    },
  }));
  for (const o of ops)
    if (!cat.some((r) => r.id === target(o)))
      throw new EngineError('not_found', `no such table or definition: ${target(o)}`);
  const refs = refsOf(edited);
  for (const o of ops)
    // an add without `default`: the empty value of its node, as a document's added field
    if (o.op === 'add' && !('default' in o))
      o.default = empty(o.schema, refs, edited.find((r) => r.id === target(o))!.data.schema);
  const shared = ops.filter((o) => o.definition !== undefined);
  const saved = Object.keys(docs).filter((d) => !same(docs[d], cat.find((r) => r.id === d)?.data.schema)); // not as stored
  const usesDoc = (s: object) => saved.some((d) => kindOf(d) === 'def' && nodes(s, refs).some((n) => n.owner === d)); // at any depth, union arms too
  return edited.flatMap((r) => {
    const def = kindOf(r.id) === 'def';
    const uses = (
      def
        ? []
        : [
            ...own(r.id).map((o) => [o, o]), // [op on this table's rows, the op it came from]
            ...shared.flatMap((o) => refPaths(r.data.schema, refs, target(o)).map((at) => [placed(o, at), o])),
          ]
    ) as [Op, Op][];
    const untouched = !own(r.id).length && !uses.length && !saved.includes(r.id) && (def || !usesDoc(r.data.schema));
    if (untouched) return [];
    if (!def) objectRoot(r.id, resolve(r.data.schema, refs));
    const rows = uses.map((u) => u[0]);
    return [
      {
        name: r.id,
        uid: r.uid,
        schema: r.data.schema as object,
        ops: def ? own(r.id) : rows,
        rows,
        src: uses.map((u) => ops.indexOf(u[1])),
      },
    ];
  });
}
