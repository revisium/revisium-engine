import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addedValue } from './added-value.ts';

const value = (s: object) => addedValue(s, {}, {});

void test('an added field takes its default', () => {
  assert.equal(value({ type: 'string', default: 'x' }), 'x');
  assert.equal(value({ type: 'number', default: null }), null);
});

void test('without a default it takes the const, then the first enum value', () => {
  assert.equal(value({ type: 'string', const: 'k' }), 'k');
  assert.equal(value({ type: 'string', enum: ['a', 'b'] }), 'a');
});

void test('else the empty value of its first type', () => {
  assert.equal(value({ type: 'string' }), '');
  assert.equal(value({ type: ['integer', 'null'] }), 0);
  assert.equal(value({ type: 'boolean' }), false);
  assert.deepEqual(value({ type: 'array', items: {} }), []);
  assert.equal(value({ type: 'null' }), null);
});

void test('an object holds its required members only', () => {
  const s = {
    type: 'object',
    required: ['a', 'b'],
    properties: { a: { type: 'number' }, b: { type: 'object', required: [], properties: {} }, c: { type: 'string' } },
  };
  assert.deepEqual(value(s), { a: 0, b: {} });
});

void test('a union takes its first arm', () => {
  assert.equal(value({ oneOf: [{ type: 'number' }, { type: 'string' }] }), 0);
});
