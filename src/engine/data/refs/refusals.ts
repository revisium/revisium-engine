import { EngineError, type ErrorCode, type Select } from '../../foundation/types/index.ts';

// All subjects in the message, the first ones as its subjects (EngineError).
export const namedRefusal = (code: ErrorCode, reason: string, subjects: Select[]) =>
  new EngineError(code, `${reason}: ${named(subjects)}`, subjects);

const named = (add: Select[]) =>
  add.map((a) => a.table + (a.id ? `/${a.id}` : '') + (a.path ? `.${a.path.join('.')}` : '')).join(', ');
