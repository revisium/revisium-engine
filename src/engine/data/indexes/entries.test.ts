import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nodes } from '../../foundation/schema-model/index.ts';
import { SEARCH, specsOf, type Entry } from './entries.ts';

const products = nodes({
  type: 'object',
  properties: {
    category: { type: 'string' },
    price: { type: 'number' },
    inStock: { type: 'boolean' },
    specs: { type: 'object', properties: { weight: { type: 'integer' } } },
    tags: { type: 'array', items: { type: 'string' } },
    sizes: { type: 'object', additionalProperties: { type: 'number' } },
    note: { type: ['string', 'number'] },
  },
});
const specOf = (entry: unknown) => specsOf(products, [entry as Entry])[0];
const refused = (entry: unknown, code: string, message: RegExp) =>
  assert.throws(() => specOf(entry), { code, message });

void test('fields in list form become keys in entry order, typed by the schema', () => {
  assert.deepEqual(specOf({ fields: [['category'], ['specs', 'weight'], ['inStock']] }), {
    kind: 'ordered',
    fields: [
      { path: 'category', type: 'text' },
      { path: 'specs.weight', type: 'number' },
      { path: 'inStock', type: 'text' },
    ],
  });
});

void test('a row time is named by its name and keyed by its column', () => {
  assert.deepEqual(specOf({ fields: ['createdAt'] }), {
    kind: 'ordered',
    fields: [{ path: '#createdAt', type: 'text', column: 'created' }],
  });
});

void test('a path through array items is a set index, alone in its entry', () => {
  assert.deepEqual(specOf({ fields: [['tags', '*']] }), { kind: 'set', fields: [{ path: 'tags[]', type: 'text' }] });
  refused({ fields: [['tags', '*'], ['price']] }, 'unsupported', /a path through an array is alone in its entry/);
});

void test('the search entry is its kind alone', () => {
  assert.equal(specOf({ kind: 'search' }), SEARCH);
  refused({ kind: 'search', fields: [['category']] }, 'unsupported', /an entry has a list of `fields` only/);
});

void test('an entry is refused for its shape, a field twice, or more than three fields', () => {
  refused({ fields: [] }, 'unsupported', /an entry has a list of `fields` only/);
  refused({ fields: [['price']], unique: true }, 'unsupported', /an entry has a list of `fields` only/);
  refused({ fields: [['price'], ['price']] }, 'unsupported', /a field twice/);
  refused({ fields: [['category'], ['price'], ['inStock'], ['specs', 'weight']] }, 'unsupported', /at most 3 fields/);
  refused({ fields: ['specs.weight'] }, 'unsupported', /a path is a list of names/);
  refused({ fields: [[{ toString: 0 }]] }, 'unsupported', /a path is a list of names/);
});

void test('a field must exist and be a scalar of one type outside a dictionary', () => {
  refused({ fields: [['missing']] }, 'dangling_ref', /x-indexes: no such field \{"fields":\[\["missing"\]\]\}/);
  refused({ fields: [['sizes', 'large']] }, 'dangling_ref', /no such field/);
  refused({ fields: [['note']] }, 'unsupported', /not a scalar of one type/);
  refused({ fields: [['specs']] }, 'unsupported', /not a scalar of one type/);
});
