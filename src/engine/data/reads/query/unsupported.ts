import { EngineError } from '../../../foundation/types/index.ts';

// The query library throws a plain Error for a query it cannot build.
export function asUnsupported<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw new EngineError('unsupported', `query: ${(e as Error).message}`);
  }
}
