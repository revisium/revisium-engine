import type { Kind } from '../../contract.ts';

type Args = { nullable?: boolean; onRemove?: string; default?: unknown; to?: unknown; of?: string };

const NAME = { type: 'string', minLength: 1 };

const MEMBERS = {
  properties: { table: { type: 'string' }, row: { type: 'string' } },
  required: ['table', 'row'],
  additionalProperties: false,
};

export const LINK: Kind = {
  version: 1,
  params: { required: ['to'], properties: { to: NAME, ...policy({ type: 'string' }) } },
  node: (a: Args) => referenceNode('string', a, { 'x-link': { to: a.to, onRemove: a.onRemove } }),
};

export const LINK_PAIR: Kind = {
  version: 1,
  params: {
    required: ['to'],
    properties: {
      to: { type: 'array', items: NAME, minItems: 1, uniqueItems: true },
      ...policy({ type: 'object', ...MEMBERS }),
    },
  },
  node: (a: Args) => ({
    ...referenceNode('object', a, { 'x-link': { to: a.to, onRemove: a.onRemove, pair: true } }),
    ...MEMBERS,
  }),
};

export const TABLE_REF: Kind = {
  version: 1,
  params: { properties: policy({ type: 'string' }) },
  node: (a: Args) => referenceNode('string', a, { 'x-table': { onRemove: a.onRemove } }),
};

export const FIELD_REF: Kind = {
  version: 1,
  params: { required: ['of'], properties: { of: NAME, ...policy({ type: 'string' }) } },
  node: (a: Args) => referenceNode('string', a, { 'x-field': { of: a.of, onRemove: a.onRemove } }),
};

function policy(value: object) {
  return {
    nullable: { type: 'boolean', default: false },
    onRemove: { enum: ['restrict', 'clear', 'remove-item'], default: 'restrict' },
    default: { anyOf: [value, { type: 'null' }] },
  };
}

function referenceNode(type: string, a: Args, keyword: object) {
  const node: Record<string, unknown> = { type: a.nullable ? [type, 'null'] : type };
  if ('default' in a) {
    node.default = a.default;
  }
  return { ...node, ...keyword };
}
