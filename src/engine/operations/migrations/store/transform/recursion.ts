import { createHash } from 'node:crypto';
import { EngineError, type LogOp, type Path } from '../../../../foundation/types/types.ts';
import { at } from './jsonb.ts';
import { below, failing, step, uncastable, type Call } from './steps.ts';

type Body = (fn: string, op: LogOp) => string;

type Leaf = (x: string, p: Path) => string;

export function stepAll(x: string, op: LogOp, rev: string, fns: string[]): string {
  if (!op.every) {
    return step(x, op, rev);
  }

  const every = op.every;
  const steps = (fn: string) => every.reduce((y, p) => step(y, { op: 'call', path: p, fn }, rev), 'x');
  const node: Body = (fn, o) => `(select ${step('y', o, rev)} from (select ${steps(fn)} as y) c)`;
  return step(x, recursion(op, fns, 'jsonb', node), rev);
}

export function failingAll(x: string, op: LogOp, fns: string[], leaf: Leaf = uncastable): string {
  if (!op.every) {
    return failing(x, op, leaf);
  }

  const every = op.every;
  const called =
    (fn: string): Leaf =>
    (y, p) =>
      `coalesce(${fn}(${at(y, p)}), false)`;
  const steps = (fn: string) => every.map((p) => failing('x', { op: 'call', path: p, fn }, called(fn)));
  const node: Body = (fn, o) => [failing('x', o, leaf), ...steps(fn)].join(' or ');
  const call = recursion(op, fns, 'boolean', node);
  return failing(x, call, called(call.fn));
}

// A pooled backend keeps pg_temp functions past the transaction (another client's too), so nothing assumes the function
// exists: the statement that needs one creates it, named by a hash of its content, when `to_regprocedure` finds none.
// Inside it `$1` is its argument, so an op that resolves references by the statement's parameters is refused.
function recursion(op: LogOp, fns: string[], returns: string, body: Body): Call {
  if (op.op === 'encode' || op.op === 'decode') {
    throw new EngineError('unsupported', `${op.path.join('.')}: a reference conversion inside a recursion`);
  }

  const hash = createHash('md5')
    .update(returns + body('', op))
    .digest('hex')
    .slice(0, 16);
  const fn = `pg_temp.r_${hash}`;
  fns.push(`do $d${hash}$ begin if to_regprocedure('${fn}(jsonb)') is null then
    create function ${fn}(x jsonb) returns ${returns} language plpgsql
    as $f${hash}$ begin return ${body(fn, below(op, op.under!))}; end $f${hash}$; end if; end $d${hash}$`);
  return { op: 'call', path: op.path.slice(0, op.under), fn };
}
