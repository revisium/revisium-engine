import type { LogOp, Path } from '../../../../foundation/types/index.ts';
import { seen } from '../../../../versioning/versions/index.ts';
import { NUMBER_TEXT, at, isType, json, pathArray, setAt, textAt } from './jsonb.ts';

export type Call = { op: 'call'; path: Path; fn: string };

export type StepOp = LogOp | Call;

type Leaf = (x: string, p: Path) => string;

type OpOf<K extends LogOp['op']> = Extract<LogOp, { op: K }>;

type Lookup = { column: string; match: string };

export const uncastable: Leaf = (x, p) => `(${isType(x, p, 'string')} and not ${textAt(x, p)} ~ '${NUMBER_TEXT}')`;

export function step(x: string, op: StepOp, rev: string): string {
  const parts = splitAtEach(op);
  if (!parts) {
    return flatStep(x, op, rev);
  }

  const [each, inner] = parts;
  const e = `e${inner.path.length}`;
  const items = `(select coalesce(jsonb_agg(${step(`${e}.v`, inner, rev)} order by ${e}.n), '[]')
    from jsonb_array_elements(${at(x, each)}) with ordinality ${e}(v, n))`;
  const values = `(select coalesce(jsonb_object_agg(${e}.k, ${step(`${e}.v`, inner, rev)}), '{}') from jsonb_each(${at(x, each)}) ${e}(k, v))`;
  return `case when ${isType(x, each, 'array')} then ${setAt(x, each, items)}
    when ${isType(x, each, 'object')} then ${setAt(x, each, values)} else ${x} end`;
}

export function failing(x: string, op: StepOp, leaf: Leaf = uncastable): string {
  const parts = splitAtEach(op);
  if (!parts) {
    return leaf(x, op.path);
  }

  const [each, inner] = parts;
  const e = `e${inner.path.length}`;
  return `case when ${isType(x, each, 'array')} then exists (select from jsonb_array_elements(${at(x, each)}) ${e}(v) where ${failing(`${e}.v`, inner, leaf)})
    when ${isType(x, each, 'object')} then exists (select from jsonb_each(${at(x, each)}) ${e}(k, v) where ${failing(`${e}.v`, inner, leaf)}) else false end`;
}

export function below<O extends StepOp>(op: O, k: number): O {
  if (op.op === 'move') {
    return { ...op, path: op.path.slice(k), to: op.to.slice(k) };
  }

  return { ...op, path: op.path.slice(k) };
}

function splitAtEach<O extends StepOp>(op: O): [Path, O] | null {
  const k = op.path.indexOf('*');
  if (k < 0) {
    return null;
  }

  return [op.path.slice(0, k), below(op, k + 1)];
}

function flatStep(x: string, op: StepOp, rev: string): string {
  switch (op.op) {
    case 'call':
      return unlessAbsent(x, op.path, setAt(x, op.path, `${op.fn}(${at(x, op.path)})`));
    case 'add':
      return addStep(x, op);
    case 'remove':
      return `(${x} #- ${pathArray(op.path)})`;
    case 'move':
      return unlessAbsent(x, op.path, setAt(`(${x} #- ${pathArray(op.path)})`, op.to, at(x, op.path)));
    case 'cast':
      return castStep(x, op);
    case 'encode':
      return swapReference(x, op.path, rev, encodeLookup(x, op));
    case 'decode':
      return swapReference(x, op.path, rev, byUid(x, op.path));
    default:
      return x;
  }
}

function unlessAbsent(x: string, p: Path, value: string): string {
  return `case when ${at(x, p)} is null then ${x} else ${value} end`;
}

function addStep(x: string, op: OpOf<'add'>): string {
  return `case when ${isType(x, op.path.slice(0, -1), 'object')} then jsonb_set(${x}, ${pathArray(op.path)}, ${json(op.default)})
        else ${x} end`;
}

function castStep(x: string, op: OpOf<'cast'>): string {
  if (op.to === 'number') {
    return castToNumber(x, op);
  }

  return `case when ${isType(x, op.path, 'number')} then ${setAt(x, op.path, `to_jsonb(${textAt(x, op.path)})`)} else ${x} end`;
}

function castToNumber(x: string, op: OpOf<'cast'>): string {
  const number = `to_jsonb((${textAt(x, op.path)})::numeric)`;
  return `case when ${isType(x, op.path, 'string')} and ${textAt(x, op.path)} ~ '${NUMBER_TEXT}' then ${setAt(x, op.path, number)}
        ${lenientElse(x, op)} else ${x} end`;
}

function lenientElse(x: string, op: OpOf<'cast'>): string {
  if (!('else' in op)) {
    return '';
  }

  return `when ${isType(x, op.path, 'string')} then ${setAt(x, op.path, json(op.else))}`;
}

// A link to a table that has no uid at the generation looks its values up as uids, as a decode does: no row matches,
// and the write path refuses the missing target (`dangling_ref`), also when the table has no rows.
function encodeLookup(x: string, op: OpOf<'encode'>): Lookup {
  if (!op.target) {
    return byUid(x, op.path);
  }

  return { column: 'w.uid::text', match: `w.tbl = '${op.target}' and w.id = ${textAt(x, op.path)}` };
}

function byUid(x: string, p: Path): Lookup {
  return { column: 'w.id', match: `w.uid = (${textAt(x, p)})::uuid` };
}

function swapReference(x: string, p: Path, rev: string, lookup: Lookup): string {
  const found = `coalesce((select to_jsonb(${lookup.column})
  from ver w where ${lookup.match} and ${seen('w', '$1', rev)}), ${at(x, p)})`;
  return `case when ${isType(x, p, 'string')} then ${setAt(x, p, found)} else ${x} end`;
}
