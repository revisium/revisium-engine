import { CATALOG, MAX_UID, type Candidate, type OneSided, type Range } from '../../../versioning/versions/index.ts';

// A place in the walk: the range (by ancestor), the pass (0 rows, 1 removals, 2 the rows of the tables one side lacks,
// after every range) and the index key of the last candidate passed.
export type Position = { ancestor: number; pass: number; after: string[] };

export type Walk = { ranges: Range[]; sided: OneSided[] };

export const ONE_SIDED = 2;

const ONE_SIDED_START: Position = { ancestor: -1, pass: ONE_SIDED, after: [CATALOG, ''] };

// No v4 uuid is all f, so the index scan begins after the versions at `lo`.
function startOf(r: Range, pass: number): Position {
  return { ancestor: r.ancestor, pass, after: pass ? [r.lo, MAX_UID] : [r.lo, MAX_UID, ''] };
}

function keyOf(pass: number, c: Candidate): string[] {
  if (pass === ONE_SIDED) {
    return [c.tbl, c.id!];
  }

  return pass ? [c.seq, c.uid] : [c.seq, c.tbl, c.id!];
}

export function past(p: Position, c: Candidate): Position {
  return { ...p, after: keyOf(p.pass, c) };
}

export function firstOf({ ranges, sided }: Walk): Position | null {
  if (ranges.length) {
    return startOf(ranges[0], 0);
  }

  return sided.length ? ONE_SIDED_START : null;
}

// After a pass: the removals of its range, then the next range, then the one-sided tables; null: the walk is done.
export function following({ ranges, sided }: Walk, p: Position): Position | null {
  const here = ranges.find((r) => r.ancestor === p.ancestor);
  const later = ranges.find((r) => r.ancestor > p.ancestor);
  if (p.pass === ONE_SIDED) {
    return null;
  }

  if (here && p.pass === 0) {
    return startOf(here, 1);
  }

  if (later) {
    return startOf(later, 0);
  }

  return sided.length ? ONE_SIDED_START : null;
}

// Enough candidates for the entries still missing at the yield seen so far; four times as many when none came yet.
export function batchSize(missing: number, examined: number, found: number): number {
  if (found) {
    return Math.ceil((missing * examined) / found);
  }

  return Math.max(missing, 4 * examined);
}
