import { EngineError } from '../types/index.ts';

export function invalid(why: string): never {
  throw new EngineError('invalid_data', why);
}
