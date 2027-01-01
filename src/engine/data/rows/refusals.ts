import { EngineError, FIRST_N, type ErrorCode } from '../../foundation/types/index.ts';

export function rowsRefused(code: ErrorCode, reason: string, rows: { table: string; id: string }[]) {
  const first = rows.slice(0, FIRST_N);
  return new EngineError(code, `${reason}: ${first.map((r) => r.id).join(', ')}`, first);
}
