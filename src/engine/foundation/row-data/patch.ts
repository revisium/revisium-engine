import { EngineError, type SchemaPatch, type Select } from '../types/index.ts';
import { plain } from './access.ts';

export const OPS = ['add', 'remove', 'replace', 'move'];

// The pointer "" names the member `r` of the box, so the whole document is replaced like any member.
type Box = { r: unknown };

type Step = { o: SchemaPatch; what: string; rows: Select[] };

const POINTER = /^(\/|$)/;
const NO_POINTER = /~[^01]|~$|\/__proto__(\/|$)/;
const INDEX = /^(0|[1-9]\d*)$/;

export function patch(doc: unknown, ops: SchemaPatch[], what = 'JSON Patch', rows: Select[] = []): any {
  const box: Box = { r: structuredClone(doc) };
  for (const o of ops) {
    if (!OPS.includes(o.op)) {
      throw new EngineError('unsupported', `${what}: ${o.op} is not supported (only ${OPS.join(', ')})`, rows);
    }
    applyOp(box, { o, what, rows });
  }
  if (box.r === undefined) {
    throw new EngineError('invalid_data', `${what} cannot apply: it removes the whole document`, rows);
  }
  return box.r;
}

function applyOp(box: Box, step: Step): void {
  const { o } = step;
  const path = keysOf(o.path, step);
  const from = o.op === 'move' ? keysOf(o.from, step) : [];
  checkOp(step, path, from);
  if (o.op === 'move') {
    put(box, path, take(box, from, step), step);
    return;
  }
  if (o.op !== 'add') {
    take(box, path, step);
  }
  if (o.op !== 'remove') {
    put(box, path, structuredClone(o.value), step);
  }
}

function checkOp(step: Step, path: string[], from: string[]): void {
  const { o } = step;
  if (o.op === 'move' && from.length < path.length && from.every((k, i) => k === path[i])) {
    refuse(step, 'a value cannot move into itself');
  }
  if ((o.op === 'add' || o.op === 'replace') && !('value' in o)) {
    refuse(step, 'no value');
  }
}

function keysOf(p: unknown, step: Step): string[] {
  if (typeof p !== 'string' || !POINTER.test(p) || NO_POINTER.test(p)) {
    return refuse(step, `not a JSON Pointer or __proto__: ${p}`);
  }
  const keys = p
    .split('/')
    .slice(1)
    .map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'));
  return ['r', ...keys];
}

function indexIn(k: string, max: number, step: Step): number {
  if (INDEX.test(k) && +k <= max) {
    return +k;
  }
  return refuse(step, `no index ${k} (0…${max})`);
}

function member(x: any, k: string, step: Step): any {
  if (Array.isArray(x)) {
    return x[indexIn(k, x.length - 1, step)];
  }
  if (plain(x) && Object.hasOwn(x, k)) {
    return x[k];
  }
  return refuse(step, `no ${k}`);
}

const parentOf = (box: Box, path: string[], step: Step): any =>
  path.slice(0, -1).reduce((x: any, k) => member(x, k, step), box);

function take(box: Box, path: string[], step: Step): unknown {
  const x = parentOf(box, path, step);
  const k = path.at(-1)!;
  const v = member(x, k, step);
  if (Array.isArray(x)) {
    x.splice(+k, 1);
  } else {
    delete x[k];
  }
  return v;
}

function put(box: Box, path: string[], v: unknown, step: Step): void {
  const x = parentOf(box, path, step);
  const k = path.at(-1)!;
  if (Array.isArray(x)) {
    x.splice(k === '-' ? x.length : indexIn(k, x.length, step), 0, v);
  } else if (plain(x)) {
    x[k] = v;
  } else {
    refuse(step, `no object or array to hold ${k}`);
  }
}

function refuse(step: Step, why: string): never {
  throw new EngineError('invalid_data', `${step.what} cannot apply ${JSON.stringify(step.o)}: ${why}`, step.rows);
}
