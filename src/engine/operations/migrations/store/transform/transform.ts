import type { LogOp, Path } from '../../../../foundation/types/index.ts';
import { seen } from '../../../../versioning/versions/index.ts';
import { at } from './jsonb.ts';
import { failingAll, stepAll } from './recursion.ts';

export type Transform = { joins: string; out: string; bad: string[]; steps: string[]; lost: string[]; fns: string[] };

const HEAD_ROW = `(select h.data from ver h where h.uid = s.uid and ${seen('h', '$1', '(select head from branch where id = $1)')})`;

const PENDING = 'exists (select from ver p where p.uid = s.uid and p.branch = $1 and p.seq = $2)';

const held = (x: string, p: Path) => `coalesce(jsonb_typeof(${at(x, p)}), 'null') <> 'null'`;

// `steps[i]` is the row before op i; `offset 0` keeps each step its own subquery, so the planner does not inline the steps
// into one expression that repeats `data` exponentially. `rev`: where references resolve.
export function transform(ops: LogOp[], rev = '$2'): Transform {
  const steps = ['s.data', ...ops.map((_, i) => `m${i}.d`)];
  const fns: string[] = [];
  const bad = ops.flatMap((op, i) => (isStrictNumberCast(op) ? [failingAll(steps[i], op, fns)] : []));
  const lost = ops.map((op, i) => lossAt(steps[i], op, fns));
  const joins = ops.map(
    (op, i) => `cross join lateral (select ${stepAll(steps[i], op, rev, fns)} as d offset 0) m${i}`,
  );
  return { joins: joins.join('\n'), out: steps.at(-1)!, bad, steps, lost, fns };
}

// The rows each input op changes, then the rows each op and the markers lose; `src[k]`: the input op of step k.
export type MigrationCopy = Omit<Transform, 'lost'> & { lost: string; count: string[] };

export function migrationCopy(r: Transform, src: number[], inputOps: number): MigrationCopy {
  const changes = (i: number) =>
    src.flatMap((s, k) => (s === i ? [`${r.steps[k]} is distinct from ${r.steps[k + 1]}`] : []));
  const lost = (i?: number) => {
    const conditions = src.flatMap((s, k) => (i === undefined || s === i ? [r.lost[k]] : []));
    return `(${conditions.join(' or ') || 'false'}) and ${PENDING}`;
  };
  const changedPerOp = [...Array(inputOps).keys()].map((i) => changes(i).join(' or ') || 'false');
  const lostPerOpAndMarkers = [...Array(inputOps + 1).keys()].map((i) => lost(i));
  return { ...r, lost: lost(), count: [...changedPerOp, ...lostPerOpAndMarkers] };
}

function isStrictNumberCast(op: LogOp): boolean {
  return op.op === 'cast' && op.to === 'number' && !('else' in op);
}

function isLenientNumberCast(op: LogOp): boolean {
  return op.op === 'cast' && op.to === 'number' && 'else' in op;
}

function erasesHeldValue(op: LogOp): boolean {
  return op.op === 'remove' || (op.op === 'derived' && op.on);
}

function lossAt(x: string, op: LogOp, fns: string[]): string {
  if (erasesHeldValue(op)) {
    return `(${failingAll(x, op, fns, held)} and ${uncommitted(x, op)})`;
  }

  if (isLenientNumberCast(op)) {
    return `(${failingAll(x, op, fns)} and ${uncommitted(x, op)})`;
  }

  return 'false';
}

function uncommitted(x: string, op: LogOp): string {
  const unit = unitOf(op);
  return `${at(x, unit)} is distinct from ${at(HEAD_ROW, unit)}`;
}

function unitOf(op: LogOp): Path {
  const bounds = [op.path.indexOf('*'), op.under ?? -1].filter((k) => k >= 0);
  return op.path.slice(0, Math.min(...bounds));
}
