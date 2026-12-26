import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyAt, timeKey, valuePath } from './index.ts';

const products = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    price: { type: 'number' },
    stock: { type: ['integer', 'null'] },
    sizes: { type: 'object', additionalProperties: { type: 'number' } },
    tags: { type: 'array', items: { type: 'string' } },
    created: { type: 'string', 'x-sys': 'createdAt' },
  },
};

void test('a plain path is typed by the schema: one number type sorts as a number, anything else as text', () => {
  assert.deepEqual(keyAt(products, 'price'), { path: 'price', type: 'number' });
  assert.deepEqual(keyAt(products, 'stock'), { path: 'stock', type: 'number' });
  assert.deepEqual(keyAt(products, 'sizes.large'), { path: 'sizes.large', type: 'number' });
  assert.deepEqual(keyAt(products, 'title'), { path: 'title', type: 'text' });
  assert.deepEqual(keyAt(products, 'missing'), { path: 'missing', type: 'text' });
});

void test('a system field is keyed by its column', () => {
  assert.deepEqual(keyAt(products, 'created'), { path: 'created', type: 'text', column: 'created' });
});

void test('a path that is empty, an array position or a wildcard has no key', () => {
  assert.equal(keyAt(products, ''), undefined);
  assert.equal(keyAt(products, 'tags[0]'), undefined);
  assert.equal(keyAt(products, 'tags[*]'), undefined);
  assert.equal(keyAt(products, ['tags', 'last']), undefined);
});

void test('a row time is keyed by its column under a path no data path can spell', () => {
  assert.deepEqual(timeKey('updatedAt'), { path: '#updatedAt', type: 'text', column: 'updated' });
});

void test('a plugin field path is names joined by dots, each optionally through array items', () => {
  assert.deepEqual(valuePath('author'), { array: false });
  assert.deepEqual(valuePath('items[].product'), { array: true });
  assert.throws(() => valuePath('items[0]'), { code: 'unsupported', message: 'link path: items[0]' });
});
