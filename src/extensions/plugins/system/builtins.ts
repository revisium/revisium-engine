import { SYS } from '../../contract.ts';
import { KINDS, type Kind } from './fields.ts';

export const BUILTINS = Object.fromEntries(KINDS.map((kind) => [`builtin:${kind}`, builtinOf(kind)]));

function builtinOf(kind: Kind) {
  return { 'x-definition': { version: 1 }, 'x-id': `sys.${kind}`, type: 'string', readOnly: true, [SYS]: kind };
}
