import { EngineError, type Op, type Path } from '../../../foundation/types/index.ts';
import { EMPTY } from '../../../foundation/row-data/index.ts';
import { ID, each as eachOf, identify, isRef, type Refs } from '../../../foundation/schema-model/index.ts';

type S = { type?: unknown; properties?: Record<string, S>; required?: string[]; oneOf?: S[]; [k: string]: unknown };

type Placing = { create: boolean; required: boolean };

type CastOp = Extract<Op, { op: 'cast' }>;

const READ: Placing = { create: false, required: false };

const noField = (p: Path) => new EngineError('not_found', `no such field: ${p.join('.')}`);

// Each op gets the id of the node it acts on; an added subtree gets its ids here.
export function editSchema(schema: object, ops: Op[], refs: Refs): object {
  const s = structuredClone(schema) as S;
  for (const op of ops) {
    if (op.op === 'add') {
      op.schema = identify(op.schema);
    }

    op.id = (op.op === 'add' ? (op.schema as S)[ID] : nodeAt(s, op.path)[ID]) as string;
    applyOp(s, op, refs);
  }

  return s;
}

function applyOp(s: S, op: Op, refs: Refs): void {
  if (op.op === 'add') {
    place(s, op.path, op.schema as S, true);
    return;
  }

  if (op.op === 'remove') {
    take(s, op.path);
    return;
  }

  if (op.op === 'move') {
    place(s, op.to, ...take(s, op.path));
    return;
  }

  if (isCast(op)) {
    castInPlace(s, op, refs);
    return;
  }

  throw new EngineError(
    'unsupported',
    `only add, remove, move, cast to number or string: ${(op as Op).path.join('.')}`,
  );
}

// Onto a system field, a file or any other schema a cast is not an op: it changes a JSON type only.
function isCast(op: Op): op is CastOp {
  return op.op === 'cast' && ['number', 'string'].includes(op.to);
}

function castInPlace(s: S, op: CastOp, refs: Refs): void {
  const n = castNode(s, op.path, refs);
  n.type = castType(n.type, op.to);
  if ('default' in n) {
    n.default = EMPTY[op.to];
  }
}

function castType(type: unknown, to: string): unknown {
  if (!Array.isArray(type)) {
    return to;
  }

  return type.map((t) => (t === 'null' ? t : to));
}

// At a kind's use the cast changes the slot that holds its type.
function castNode(s: S, p: Path, refs: Refs) {
  const n = nodeAt(s, p);
  if (!isRef(n)) {
    return n;
  }

  const slot = (refs[n.$ref] as { typeSlot?: string })?.typeSlot;
  if (!slot) {
    throw new EngineError('unsupported', `${n.$ref} has no type to cast: ${p.join('.')}`);
  }

  return n['x-with'][slot];
}

function nodeAt(s: S, p: Path): any {
  const parent = parentOf(s, p);
  const key = p[p.length - 1];
  const node = key === '*' ? each(parent, p) : parent.properties?.[key];
  if (!node) {
    throw noField(p);
  }

  return node;
}

function take(s: S, p: Path): [S, boolean] {
  const parent = parentOf(s, p);
  const key = p[p.length - 1];
  const prop = parent.properties?.[key];
  if (!prop) {
    throw noField(p);
  }

  delete parent.properties![key];
  const required = parent.required?.includes(key) ?? false;
  parent.required = parent.required?.filter((k) => k !== key);
  return [prop, required];
}

function place(s: S, p: Path, prop: S, required: boolean): void {
  const parent = parentOf(s, p, { create: true, required });
  const key = p[p.length - 1];
  (parent.properties ??= {})[key] = prop;
  if (required) {
    (parent.required ??= []).push(key);
  }
}

function parentOf(s: S, p: Path, placing: Placing = READ): S {
  let node = s;
  for (const key of p.slice(0, -1)) {
    refuseRef(node, p);
    node = key === '*' ? each(node, p) : memberOf(node, key, p, placing);
  }

  refuseRef(node, p);
  return node;
}

function memberOf(s: S, key: string, p: Path, placing: Placing): S {
  if (!s.properties?.[key] && !placing.create) {
    throw noField(p);
  }

  s.properties ??= {};
  if (!s.properties[key]) {
    s.properties[key] = { type: 'object', additionalProperties: false, required: [], properties: {} };
    if (placing.required) {
      (s.required ??= []).push(key);
    }
  }

  return s.properties[key];
}

function each(s: S, p: Path): S {
  const found = eachOf(s);
  if (!found) {
    throw new EngineError('not_found', `not an array or dictionary: ${p.join('.')}`);
  }

  return found;
}

function refuseRef(s: S, p: Path): void {
  if (s.$ref) {
    throw new EngineError('unsupported', `path into a $ref, change the definition instead: ${p.join('.')}`);
  }
}
