import type { Transform } from './transform.ts';

const PENDING = 'exists (select from ver p where p.uid = s.uid and p.branch = $1 and p.seq = $2)';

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
