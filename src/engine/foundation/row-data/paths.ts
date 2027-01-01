import { EngineError, type LogOp, type Op, type Path } from '../types/index.ts';

export function pathChecked(p: unknown): void {
  if (!Array.isArray(p) || !p.every((k) => typeof k === 'string')) {
    throw new EngineError('invalid_data', `a path is a list of names, not ${JSON.stringify(p)}`);
  }
}

export const samePath = (a: Path, b: Path) => a.length === b.length && a.every((k, i) => k === b[i]);

export const under = (p: Path, prefix: Path) => prefix.length <= p.length && prefix.every((k, i) => k === p[i]);

export const underPattern = (p: Path, pattern: Path) =>
  pattern.length <= p.length && pattern.every((k, i) => k === '*' || k === p[i]);

export const pointer = (p: Path) => p.map((k) => `/${k.replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');

export const followOps = (p: Path | null, ops: readonly (Op | LogOp)[]) => ops.reduce<Path | null>(followOp, p);

function followOp(p: Path | null, o: Op | LogOp): Path | null {
  if (!p || !under(p, o.path)) {
    return p;
  }
  if (o.op === 'remove') {
    return null;
  }
  if (o.op === 'move') {
    return [...o.to, ...p.slice(o.path.length)];
  }
  return p;
}
