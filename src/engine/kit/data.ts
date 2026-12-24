// Row data as object fields: a path is segments, object keys only ('*' = every array element, for `map`). An array,
// or a place `stop` names, is one value; an absent key is not null.
import { isDeepStrictEqual as same } from 'node:util';
import type { ErrorCode } from '../contract/types.ts';
import { EngineError, type LogOp, type Op, type Path, type SchemaPatch, type Select } from '../contract/types.ts';
import { FIRST_N } from '../contract/limits.ts';

export { FIRST_N }; // the subjects a refusal names at most (contract/limits.ts)
// A refusal naming rows: the first FIRST_N, by id in the message and as its subjects.
export function rowsRefused(code: ErrorCode, reason: string, rows: { table: string; id: string }[]) {
  const first = rows.slice(0, FIRST_N);
  return new EngineError(code, `${reason}: ${first.map((r) => r.id).join(', ')}`, first);
}

export const plain = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
// A path a client gives is a list of names: anything else (a string, nothing) is invalid_data, before it is read.
export function pathChecked(p: unknown) {
  if (!Array.isArray(p) || !p.every((k) => typeof k === 'string'))
    throw new EngineError('invalid_data', `a path is a list of names, not ${JSON.stringify(p)}`);
}
// Two paths are the same path segment by segment (a segment may hold a comma or a dot).
export const samePath = (a: Path, b: Path) => a.length === b.length && a.every((k, i) => k === b[i]);
// `p` at or below `prefix`, segment by segment.
export const under = (p: Path, prefix: Path) => prefix.length <= p.length && prefix.every((k, i) => k === p[i]);
// `p` at or below `pattern`, whose '*' matches any segment.
export const underPattern = (p: Path, pattern: Path) =>
  pattern.length <= p.length && pattern.every((k, i) => k === '*' || k === p[i]);
// A field path through migration ops: moved with its field, null once the field is removed.
export const followOps = (p: Path | null, ops: readonly (Op | LogOp)[]) =>
  ops.reduce<Path | null>(
    (x, o) =>
      !x || !under(x, o.path)
        ? x
        : o.op === 'remove'
          ? null
          : o.op === 'move'
            ? [...o.to, ...x.slice(o.path.length)]
            : x,
    p,
  );
// xs without repeats (by JSON value), first kept.
export const uniq = <T>(xs: T[]): T[] => [...new Map(xs.map((x) => [JSON.stringify(x), x])).values()];
// fn on each of xs, one call after another.
export const seq = async <T, R>(xs: T[], fn: (x: T) => Promise<R>) => {
  const out: R[] = [];
  for (const x of xs) out.push(await fn(x));
  return out;
};
// The empty value of a JSON type: an added required field's without a default, a cast's.
export const EMPTY: Record<string, unknown> = { string: '', number: 0, integer: 0, boolean: false, array: [] };
export const get = (x: unknown, p: Path): any => p.reduce((o: any, k) => (plain(o) ? o[k] : undefined), x);
// The JSON Pointer of a concrete path (`~` and `/` escaped).
export const pointer = (p: Path) => p.map((k) => `/${k.replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');
// `x` with `v` at `p`, objects created on the way.
export const set = (x: any, [k, ...rest]: Path, v: unknown): any => ({
  ...x,
  [k]: rest.length ? set(x?.[k], rest, v) : v,
});
// `x` with fn(value) at every place `p` reaches; an absent place stays absent.
export const map = (x: any, [k, ...rest]: Path, fn: (v: any, at: Path) => unknown, at: Path = []): any =>
  // at: the concrete path
  k === undefined
    ? fn(x, at)
    : k === '*'
      ? Array.isArray(x)
        ? x.map((e, i) => map(e, rest, fn, [...at, String(i)]))
        : x
      : plain(x) && k in x
        ? { ...x, [k]: map(x[k], rest, fn, [...at, k]) }
        : x;
// `to` with the value of `from` at `p` (absent in `from` = absent in the result).
export function graft(to: any, from: any, [k, ...rest]: Path): any {
  const { [k]: _, ...others } = plain(to) ? to : {};
  const v = rest.length ? graft(to?.[k], from?.[k], rest) : from?.[k];
  return v === undefined ? others : { ...others, [k]: v };
}
// Paths whose values differ, in key order.
export const changed = (a: unknown, b: unknown, stop = (_: Path) => false, at: Path = []): Path[] =>
  plain(a) && plain(b) && !stop(at)
    ? [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((k) => changed(a[k], b[k], stop, [...at, k]))
    : same(a, b)
      ? []
      : [at];
// JSON Patch (RFC 6902: add, remove, replace, move; RFC 6901 pointers) on a copy of `doc`, for rows and schema documents.
// Another op is unsupported; an operation that cannot apply refuses the whole patch (invalid_data, naming `rows`).
export const OPS = ['add', 'remove', 'replace', 'move'];
export function patch(doc: unknown, ops: SchemaPatch[], what = 'JSON Patch', rows: Select[] = []): any {
  const box = { r: structuredClone(doc) }; // "" is the member r of the box
  for (const o of ops) {
    if (!OPS.includes(o.op))
      throw new EngineError('unsupported', `${what}: ${o.op} is not supported (only ${OPS.join(', ')})`, rows);
    const bad = (why: string): never => {
      throw new EngineError('invalid_data', `${what} cannot apply ${JSON.stringify(o)}: ${why}`, rows);
    };
    const keys = (p: unknown) =>
      typeof p === 'string' && /^(\/|$)/.test(p) && !/~[^01]|~$|\/__proto__(\/|$)/.test(p)
        ? [
            'r',
            ...p
              .split('/')
              .slice(1)
              .map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~')),
          ]
        : bad(`not a JSON Pointer or __proto__: ${p}`);
    const index = (k: string, max: number) =>
      /^(0|[1-9]\d*)$/.test(k) && +k <= max ? +k : bad(`no index ${k} (0…${max})`); // no leading zero
    const member = (x: any, k: string) =>
      Array.isArray(x) ? x[index(k, x.length - 1)] : plain(x) && Object.hasOwn(x, k) ? x[k] : bad(`no ${k}`);
    const parent = (path: string[]): any => path.slice(0, -1).reduce(member, box);
    const take = (path: string[]) => {
      const x = parent(path);
      const k = path.at(-1)!;
      const v = member(x, k);
      if (Array.isArray(x)) x.splice(+k, 1);
      else delete x[k];
      return v;
    };
    const put = (path: string[], v: unknown) => {
      const x = parent(path);
      const k = path.at(-1)!;
      if (Array.isArray(x)) x.splice(k === '-' ? x.length : index(k, x.length), 0, v);
      else if (plain(x)) x[k] = v;
      else bad(`no object or array to hold ${k}`);
    };
    const path = keys(o.path);
    const from = o.op === 'move' ? keys(o.from) : [];
    if (o.op === 'move' && from.length < path.length && from.every((k, i) => k === path[i]))
      bad('a value cannot move into itself');
    if ((o.op === 'add' || o.op === 'replace') && !('value' in o)) bad('no value');
    const moved = o.op === 'move' ? take(from) : o.op !== 'add' && take(path);
    if (o.op !== 'remove') put(path, o.op === 'move' ? moved : structuredClone(o.value));
  }
  if (box.r === undefined)
    throw new EngineError('invalid_data', `${what} cannot apply: it removes the whole document`, rows);
  return box.r;
}
