import type { LogEntry, LogOp } from '../../foundation/types/index.ts';

// Steps match by position and step id; null: the logs diverged.
export function stepsAfter(a: LogEntry[] = [], b: LogEntry[] = []): LogEntry[] | null {
  if (!a.every((e, i) => b[i]?.g === e.g)) {
    return null;
  }

  return b.slice(a.length);
}

export function logOps(l: LogEntry[] | null | undefined): LogOp[] {
  return (l ?? []).flatMap((e) => e.ops);
}
