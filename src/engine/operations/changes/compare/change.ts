import type { LogEntry } from '../../../foundation/types/types.ts';

export type Entry = { key: string; [k: string]: unknown };

export function changeOf(r: { from_id: string | null; to_id: string | null }) {
  if (!r.from_id) {
    return { kind: 'added' };
  }

  if (!r.to_id) {
    return { kind: 'removed' };
  }

  if (r.from_id !== r.to_id) {
    return { kind: 'changed', renamedFrom: r.from_id };
  }

  return { kind: 'changed' };
}

export function stepsField(steps: LogEntry[] | null) {
  if (steps === null) {
    return { diverged: true };
  }

  return steps.length ? { steps } : {};
}
