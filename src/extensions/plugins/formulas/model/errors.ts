import { EngineError } from '../../../../engine/foundation/types/index.ts';

export const bad = (message: string) => new EngineError('invalid_data', message);

export const unsupported = (message: string) => new EngineError('unsupported', message);
