import { EngineError, type ErrorCode, type Select } from '../../foundation/types/index.ts';
import { uniq } from '../../foundation/kit/index.ts';
import { REPAIRS } from './cap.ts';

// All subjects in the message, the first ones as its subjects (EngineError).
export const namedRefusal = (code: ErrorCode, reason: string, subjects: Select[]) =>
  new EngineError(code, `${reason}: ${named(subjects)}`, subjects);

const named = (add: Select[]) =>
  add.map((a) => a.table + (a.id ? `/${a.id}` : '') + (a.path ? `.${a.path.join('.')}` : '')).join(', ');

type Named = { table: string; id: string };

// A removal some restrict reference holds: `in_use`, naming each referring row once.
export const linkedRefusal = (removal: Named, by: Named[]) =>
  new EngineError(
    'in_use',
    `${removal.table}/${removal.id} is linked`,
    uniq(by.map((b) => ({ table: b.table, id: b.id }))),
  );

export const tooManyRepairs = (removal: Named, rows: number) =>
  new EngineError('too_large', `${removal.table}/${removal.id}: ${rows} rows to repair, over ${REPAIRS}`);
