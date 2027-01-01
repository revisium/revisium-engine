import { EngineError } from '../../engine/foundation/types/index.ts';

export type Level = 'off' | 'admin' | 'changes' | 'edits';

export const LEVELS: Level[] = ['off', 'admin', 'changes', 'edits'];

export const [ADMIN, CHANGES, EDITS] = [1, 2, 3];

export function settableLevel(level: unknown): number {
  const n = LEVELS.indexOf(level as Level);
  if (n < 0) {
    throw new EngineError('invalid_data', `no audit level ${String(level)}: off, admin, changes or edits`);
  }
  return n;
}
