import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIELD_REF, LINK, LINK_PAIR, TABLE_REF } from './kinds.ts';

void test('a link writes a string node naming its table and removal policy', () => {
  assert.deepEqual(LINK.node({ to: 'authors', onRemove: 'restrict' }), {
    type: 'string',
    'x-link': { to: 'authors', onRemove: 'restrict' },
  });
});

void test('a nullable reference admits null, and a given default is kept, null included', () => {
  assert.deepEqual(TABLE_REF.node({ nullable: true, onRemove: 'clear', default: null }), {
    type: ['string', 'null'],
    default: null,
    'x-table': { onRemove: 'clear' },
  });
});

void test('a pair is an object of table and row, whatever the number of its tables', () => {
  assert.deepEqual(LINK_PAIR.node({ to: ['authors'], onRemove: 'restrict' }), {
    type: 'object',
    'x-link': { to: ['authors'], onRemove: 'restrict', pair: true },
    properties: { table: { type: 'string' }, row: { type: 'string' } },
    required: ['table', 'row'],
    additionalProperties: false,
  });
});

void test('a field reference names the top-level field holding its table', () => {
  assert.deepEqual(FIELD_REF.node({ of: 'source', onRemove: 'restrict' }), {
    type: 'string',
    'x-field': { of: 'source', onRemove: 'restrict' },
  });
});
