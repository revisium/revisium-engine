import { EngineError } from '../../../foundation/types/types.ts';

export const refused = (why: string) => new EngineError('unsupported', why);
