import type { Path } from '../../../../engine/foundation/types/index.ts';
import type { Kind, Node } from '../../../contract.ts';

export const KEYWORD = 'x-formula';
export const REF = 'builtin:Formula';
export const WITH = 'x-with';
export const ID = 'x-id';

const SCALARS = ['string', 'number', 'integer', 'boolean'];

export type FormulaNode = { n: Node; id: string; keys: Path; text: string };

// The kind: its result type a slot (a scalar, nullable or not, and a default), its expression a value.
export const formulaKind: Kind = {
  version: 1,
  typeSlot: 'result',
  params: {
    required: ['result', 'expression'],
    properties: {
      result: {
        'x-slot': true,
        type: 'object',
        required: ['type'],
        additionalProperties: false,
        properties: { type: { enum: [...SCALARS, ...SCALARS.map((t) => [t, 'null'])] }, default: {} },
      },
      expression: { type: 'string' },
    },
  },
  node: (a) => ({ ...a.result, [KEYWORD]: { expression: a.expression } }),
};

// Formula nodes by identity: use sites passed and x-id (one definition's formula at two places = two entries); of a tree
// (the keyword) or of a document as written (the kind's use).
export function formulasOf(ns: Node[]): FormulaNode[] {
  return ns
    .filter((n) => n.path && (KEYWORD in n.schema || n.schema.$ref === REF))
    .map((n) => ({
      n,
      id: [...(n.site ?? []), n.schema[ID]].join('/'),
      keys: n.path!,
      text: (n.schema[KEYWORD] ?? n.schema[WITH]).expression as string,
    }));
}

export function byId(ns: Node[]): Map<string, FormulaNode> {
  return new Map(formulasOf(ns).map((f) => [f.id, f]));
}
