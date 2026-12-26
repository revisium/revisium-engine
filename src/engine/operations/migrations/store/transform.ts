// One migration op -> one step of a jsonb transform (generated SQL). Ops of one table chain into one pass over its rows.
import { createHash } from 'node:crypto';
import { EngineError, type LogOp, type Path } from '../../../foundation/types/types.ts';
import { seen } from '../../../versioning/versions/index.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';

// A strict JSON-number text: no spaces, NaN or Infinity, which ::numeric would accept.
const NUMBER_TEXT = '^-?[0-9]+(\\.[0-9]+)?([eE][+-]?[0-9]{1,3})?$';

// A SQL string literal.
const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;

const arr = (p: Path) => `array[${p.map(lit).join(', ')}]::text[]`;
const json = (v: unknown) => `${lit(JSON.stringify(v))}::jsonb`;
const at = (x: string, p: Path) => `(${x} #> ${arr(p)})`;
const isType = (x: string, p: Path, type: string) => `jsonb_typeof(${at(x, p)}) = '${type}'`;

// Sets `v` at path `p`, creating missing or null parent objects (jsonb_set alone creates only the last key).
const setAt = (x: string, p: Path, v: string): string =>
  !p.length
    ? v
    : p.length === 1
      ? `jsonb_set(${x}, ${arr(p)}, ${v})`
      : `jsonb_set(${x}, ${arr(p.slice(0, 1))}, ${setAt(`coalesce(nullif(${x} -> ${lit(p[0])}, 'null'), '{}')`, p.slice(1), v)})`;

// A call of function `fn` on the value at the path (an op inside a recursion: `recursion`).
type Call = { op: 'call'; path: Path; fn: string };

// Absent stays absent (move checks it: jsonb_set with an SQL null would null the whole row);
// a JSON null is neither a string nor a number, so cast keeps it.
function flat(x: string, op: LogOp | Call, rev: string): string {
  switch (op.op) {
    case 'call':
      return `case when ${at(x, op.path)} is null then ${x} else ${setAt(x, op.path, `${op.fn}(${at(x, op.path)})`)} end`;
    case 'add': // only into a parent object the row holds: an absent optional parent or a null one stays as it is
      return `case when ${isType(x, op.path.slice(0, -1), 'object')} then jsonb_set(${x}, ${arr(op.path)}, ${json(op.default)})
        else ${x} end`;
    case 'remove':
      return `(${x} #- ${arr(op.path)})`;
    case 'move':
      return `case when ${at(x, op.path)} is null then ${x} else ${setAt(`(${x} #- ${arr(op.path)})`, op.to, at(x, op.path))} end`;
    case 'cast':
      return op.to === 'number' // a string that is no number: `else` when lenient, else left alone and refused by the pre-check
        ? `case when ${isType(x, op.path, 'string')} and ${x} #>> ${arr(op.path)} ~ '${NUMBER_TEXT}' then ${setAt(x, op.path, `to_jsonb((${x} #>> ${arr(op.path)})::numeric)`)}
        ${'else' in op ? `when ${isType(x, op.path, 'string')} then ${setAt(x, op.path, json(op.else))}` : ''} else ${x} end`
        : // number -> string keeps the stored text form (a value cast from '1.50' becomes "1.50")
          `case when ${isType(x, op.path, 'number')} then ${setAt(x, op.path, `to_jsonb(${x} #>> ${arr(op.path)})`)} else ${x} end`;
    case 'encode':
    case 'decode':
      return swap(x, op.path, op.op === 'encode' ? op.target : null, rev);
    default:
      return x; // derived: the schema changes, the rows do not (they are validated)
  }
}

// A reference converted where a field becomes one (encode: the uid of the row of table `target` with that id) or stops being
// one (decode: the id of the row with that uid), at revision `rev` of branch $1 (a job's copy: its generation G, where an
// apply's rows are already; a merge's replay: the Draft). A name nothing holds stays as it is: the write path refuses it.
const swap = (x: string, p: Path, tbl: string | null, rev: string) =>
  `case when ${isType(x, p, 'string')} then ${setAt(
    x,
    p,
    `coalesce((select to_jsonb(${tbl ? 'w.uid::text' : 'w.id'})
  from ver w where ${tbl ? `w.tbl = '${tbl}' and w.id = ${x} #>> ${arr(p)}` : `w.uid = (${x} #>> ${arr(p)})::uuid`} and ${seen('w', '$1', rev)}), ${at(x, p)})`,
  )} else ${x} end`;

const uncastable = (x: string, p: Path) => `(${isType(x, p, 'string')} and not ${x} #>> ${arr(p)} ~ '${NUMBER_TEXT}')`;

// A path segment '*' = every element of that array or value of that dictionary: split there, the rest of the op applies to
// each element (alias e<n> by remaining length, unique per nesting level). Move stays in its element (schema/ops.ts `plan`).
function split<O extends LogOp | Call>(op: O): [Path, O] | null {
  const k = op.path.indexOf('*');
  if (k < 0) return null;
  return [op.path.slice(0, k), below(op, k + 1)];
}
// The op relative to its place at path[0, k).
const below = <O extends LogOp | Call>(op: O, k: number) =>
  ({ ...op, path: op.path.slice(k), ...(op.op === 'move' ? { to: op.to.slice(k) } : {}) }) as O;

function step(x: string, op: LogOp | Call, rev: string): string {
  const s = split(op);
  if (!s) return flat(x, op, rev);
  const [a, inner] = s;
  const e = `e${inner.path.length}`;
  return `case when ${isType(x, a, 'array')} then ${setAt(
    x,
    a,
    `(select coalesce(jsonb_agg(${step(`${e}.v`, inner, rev)} order by ${e}.n), '[]')
    from jsonb_array_elements(${at(x, a)}) with ordinality ${e}(v, n))`,
  )}
    when ${isType(x, a, 'object')} then ${setAt(x, a, `(select coalesce(jsonb_object_agg(${e}.k, ${step(`${e}.v`, inner, rev)}), '{}') from jsonb_each(${at(x, a)}) ${e}(k, v))`)} else ${x} end`;
}

// Whether `leaf` holds at the op's path in `x` (every element under a '*').
function failing(x: string, op: LogOp | Call, leaf = uncastable): string {
  const s = split(op);
  if (!s) return leaf(x, op.path);
  const [a, inner] = s;
  const e = `e${inner.path.length}`;
  return `case when ${isType(x, a, 'array')} then exists (select from jsonb_array_elements(${at(x, a)}) ${e}(v) where ${failing(`${e}.v`, inner, leaf)})
    when ${isType(x, a, 'object')} then exists (select from jsonb_each(${at(x, a)}) ${e}(k, v) where ${failing(`${e}.v`, inner, leaf)}) else false end`;
}

// An op inside a recursion (contract/types.ts `Repeat`) as a call on its node below path[0, under) of a function (made by
// `fns`, run first in the statement's transaction): `body`, the op at one node, given the function (for the steps below).
// Nothing assumes the function exists: a pooled backend keeps pg_temp functions past the transaction (another client's
// too), so the statement that needs one creates it, by a name hashed from its content, when `to_regprocedure` finds none.
// Inside the function `$1` is its argument: an op that resolves references by the statement's parameters is refused.
function recursion(op: LogOp, fns: string[], returns: string, body: (fn: string, o: LogOp) => string): Call {
  const converts = op.op === 'encode' || op.op === 'decode';
  if (converts) throw new EngineError('unsupported', `${op.path.join('.')}: a reference conversion inside a recursion`);
  const hash = createHash('md5')
    .update(returns + body('', op))
    .digest('hex');
  const fn = `pg_temp.r_${hash.slice(0, 16)}`;
  const [tag, outer] = [`$f${hash.slice(0, 16)}$`, `$d${hash.slice(0, 16)}$`];
  fns.push(`do ${outer} begin if to_regprocedure('${fn}(jsonb)') is null then
    create function ${fn}(x jsonb) returns ${returns} language plpgsql
    as ${tag} begin return ${body(fn, below(op, op.under!))}; end ${tag}; end if; end ${outer}`);
  return { op: 'call', path: op.path.slice(0, op.under), fn };
}

// The op at every node of its recursion, the steps below first (a child's field renamed before its parent's own).
function stepAll(x: string, op: LogOp, rev: string, fns: string[]): string {
  if (!op.every) return step(x, op, rev);
  const steps = (fn: string) => op.every!.reduce((y, p) => step(y, { op: 'call', path: p, fn }, rev), 'x');
  const node = (fn: string, o: LogOp) => `(select ${step('y', o, rev)} from (select ${steps(fn)} as y) c)`;
  return step(x, recursion(op, fns, 'jsonb', node), rev);
}

// Whether `leaf` holds at the op's path at any node of its recursion.
function failingAll(x: string, op: LogOp, fns: string[], leaf = uncastable): string {
  if (!op.every) return failing(x, op, leaf);
  const called = (fn: string) => (y: string, p: Path) => `coalesce(${fn}(${at(y, p)}), false)`;
  const steps = (fn: string) => op.every!.map((p) => failing('x', { op: 'call', path: p, fn }, called(fn)));
  const node = (fn: string, o: LogOp) => [failing('x', o, leaf), ...steps(fn)].join(' or ');
  const call = recursion(op, fns, 'boolean', node);
  return failing(x, call, called(call.fn));
}

// Lateral joins over `s.data`, one per op; `offset 0` keeps each step a separate subquery so the
// planner does not inline the steps into one expression that repeats `data` exponentially.
// `steps[i]` / `steps[i + 1]` = the row before / after op i.
export function transform(ops: LogOp[], rev = '$2') {
  // rev: where references resolve (swap)
  const steps = ['s.data', ...ops.map((_, i) => `m${i}.d`)];
  const fns: string[] = []; // the functions of ops inside a recursion: run first, in the statement's transaction
  const bad = ops.flatMap((op, i) =>
    op.op === 'cast' && op.to === 'number' && !('else' in op) ? [failingAll(steps[i], op, fns)] : [],
  );
  // Loss per op (`false`: none): a value removed, replaced by a lenient cast's `else`, or made computed (marker `derived` on),
  // where the row differs from its Head row (s.uid) in the unit holding it (the path above any '*' or recursion).
  const held = (x: string, p: Path) => `coalesce(jsonb_typeof(${at(x, p)}), 'null') <> 'null'`,
    head = `(select h.data from ver h where h.uid = s.uid and ${seen('h', '$1', '(select head from branch where id = $1)')})`,
    unit = (op: LogOp) => op.path.slice(0, Math.min(...[op.path.indexOf('*'), op.under ?? -1].filter((k) => k >= 0))),
    uncommitted = (op: LogOp, i: number) => `${at(steps[i], unit(op))} is distinct from ${at(head, unit(op))}`,
    lost = ops.map((op, i) =>
      op.op === 'remove' || (op.op === 'derived' && op.on)
        ? `(${failingAll(steps[i], op, fns, held)} and ${uncommitted(op, i)})`
        : op.op === 'cast' && op.to === 'number' && 'else' in op
          ? `(${failingAll(steps[i], op, fns)} and ${uncommitted(op, i)})`
          : 'false',
    );
  const joins = ops.map(
    (op, i) => `cross join lateral (select ${stepAll(steps[i], op, rev, fns)} as d offset 0) m${i}`,
  );
  return { joins: joins.join('\n'), out: steps.at(-1)!, bad, steps, lost, fns };
}

// Rows through `l` (a merge's replay) at the target Draft, before any write of the merge: names resolve there. Stored rows by
// uid (no JSON round trip: a number keeps its text), in-memory ones by key. `bad`: a value a strict cast of its step refuses.
export async function replay(
  q: Q,
  p: Point,
  l: LogOp[],
  rows: string | string[] | Record<string, unknown>,
  text = false,
) {
  // string: every row of that table; text: data as JSON text
  const by = typeof rows === 'string' ? 'v.tbl = $3::uuid' : 'v.uid = any($3::uuid[])',
    { out, joins, bad, lost, fns } = transform(l),
    from =
      typeof rows !== 'object' || Array.isArray(rows)
        ? `select v.uid, v.uid::text as k, v.id, v.data, v.seq = $2 as pending from ver v where ${by} and ${seen('v', '$1', '$2')}`
        : 'select null::uuid as uid, x.key as k, null::text as id, x.value as data, false as pending from jsonb_each($3::jsonb) x';
  // Text, not an `sql` template (a named exception, as generation.ts `copy`): the transform is SQL text generated with its
  // literals, and refers to the statement's parameters by number ($1 the branch, $2 the Draft).
  for (const f of fns) await q.query(f);
  const { rows: r } = await q.query(
    `select s.k, s.id, ${out}${text ? '::text' : ''} as data, ${bad.join(' or ') || 'false'} as bad,
      s.pending and (${lost.join(' or ') || 'false'}) as lost
    from (${from}) s
    ${joins}
    where $1::int is not null and $2::bigint is not null`,
    [p.branch, p.rev, typeof rows === 'object' && !Array.isArray(rows) ? JSON.stringify(rows) : rows],
  );
  return r as { k: string; id: string | null; data: any; bad: boolean; lost: boolean }[];
}

// The SQL of a migration's copy (features/migration/job.ts): the transform `r` of a table's rows with `src[k]`, the
// input op of step k, counting per input op the rows it changes, and the rows each op and the markers lose.
export function migrationCopy<R extends { steps: string[]; lost: string[] }>(r: R, src: number[], n: number) {
  const changes = (i: number) =>
    src.flatMap((s, k) => (s === i ? [`${r.steps[k]} is distinct from ${r.steps[k + 1]}`] : []));
  const pending = 'exists (select from ver p where p.uid = s.uid and p.branch = $1 and p.seq = $2)'; // a version in the Draft
  const lost = (i?: number) =>
    `(${src.flatMap((s, k) => (i === undefined || s === i ? [r.lost[k]] : [])).join(' or ') || 'false'}) and ${pending}`;
  return {
    ...r,
    lost: lost(),
    count: [
      ...[...Array(n).keys()].map((i) => changes(i).join(' or ') || 'false'),
      ...[...Array(n + 1).keys()].map(lost),
    ],
  };
}
