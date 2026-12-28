import { EngineError, type ErrorCode, type Select } from '../types/index.ts';
import { DEFINITION, DIALECT, ID, ORDER, PARAM, PARAMS, SLOT, WITH, isRef } from './keywords.ts';
import { invalid } from './refusals.ts';
import type { Node, Refs } from './types.ts';
import { effective } from './walk.ts';

const BESIDE_REF = ['$ref', WITH, 'title', 'description', ID, ORDER];
const OWN = [...DIALECT, DEFINITION];

// The names the bundle gives its own `$defs` entries: a bound target's holds "?", a catalog target's is its ref.
const RESERVED = /\?|^(builtin|project):/;

export function refuseReservedNames(all: Node[]): void {
  const [reserved] = all.flatMap((n) =>
    Object.keys(n.schema.$defs ?? {})
      .filter((k) => RESERVED.test(k))
      .map((k) => `${n.ptr}/$defs/${k}`),
  );
  if (reserved) {
    invalid(`${reserved}: a $defs name may not hold "?" or start with builtin: or project: (bundle names)`);
  }
}

export function checkWritten(all: Node[], name: string, refs?: Refs): void {
  for (const n of all) {
    checkNode(n, name, refs);
  }
  for (const d of all.filter((n) => definitionOf(n) === n)) {
    checkParams(d, all, name);
  }
}

function checkNode(n: Node, name: string, refs?: Refs): void {
  const beside = isRef(n.schema) && Object.keys(n.schema).find((k) => !BESIDE_REF.includes(k));
  if (beside) {
    refuse(name, n, `${beside} beside $ref (a $ref replaces its node: only x-with, title, description)`);
  }
  const keyword = Object.keys(n.schema).find((k) => k.startsWith('x-') && !OWN.includes(k));
  if (keyword && !name.startsWith('builtin:')) {
    refuse(name, n, `${keyword}: written as a $ref to a kind (builtin:Link, …)`);
  }
  try {
    effective(n.schema, refs);
  } catch (e) {
    refuse(name, n, (e as Error).message);
  }
}

function checkParams(d: Node, all: Node[], name: string): void {
  const declared = d.schema[PARAMS]?.properties ?? {};
  const marked = all.filter((n) => PARAM in n.schema && definitionOf(n) === d);
  const undeclared = marked.find((n) => !Object.hasOwn(declared, n.schema[PARAM]));
  if (undeclared) {
    refuse(name, undeclared, `x-param ${undeclared.schema[PARAM]} is not declared in x-params`);
  }
  for (const [k, p] of Object.entries(declared)) {
    if (!(p as any)?.[SLOT]) {
      refuse(name, d, `x-params ${k}: a definition declares schema slots only ("x-slot": true)`, 'unsupported');
    }
    if (!marked.some((n) => n.schema[PARAM] === k)) {
      refuse(name, d, `x-params ${k}: no node is marked x-param ${k}`);
    }
  }
}

const definitionOf = (n: Node): Node => (n.via === '$defs' || !n.parent ? n : definitionOf(n.parent));

function refuse(name: string, n: Node, why: string, code: ErrorCode = 'invalid_data'): never {
  throw new EngineError(code, `${name}${n.ptr}: ${why}`, [subjectOf(name, n)]);
}

function subjectOf(name: string, n: Node): Select {
  const subject: Select = { table: name };
  if (n.path) {
    subject.path = n.path;
  }
  return subject;
}
