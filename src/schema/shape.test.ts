import assert from 'node:assert/strict';
import { test } from 'node:test';
import { field } from './field.ts';
import { indexedIn, keysOf, objectNode } from './shape.ts';

void test('a text path is the keys the engine stores, array items as *', () => {
  assert.deepEqual(keysOf('a'), ['a']);
  assert.deepEqual(keysOf('a.b'), ['a', 'b']);
  assert.deepEqual(keysOf('a[]'), ['a', '*']);
  assert.deepEqual(keysOf('a[].b'), ['a', '*', 'b']);
});

void test('an object node requires every member but the optional ones and admits no other', () => {
  const shape = { title: field({ type: 'string' }), note: field({ type: 'string' }).optional() };
  assert.deepEqual(objectNode(shape), {
    type: 'object',
    properties: { title: { type: 'string' }, note: { type: 'string' } },
    required: ['title'],
    additionalProperties: false,
  });
});

void test('the indexed paths of a shape are its members marked with index, below their keys', () => {
  const shape = { title: field({ type: 'string' }).index(), note: field({ type: 'string' }) };
  assert.deepEqual(indexedIn(shape), [['title']]);
});
