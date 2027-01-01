import assert from 'node:assert/strict';
import { test } from 'vitest';
import { nodes } from '../../../../foundation/schema-model/index.ts';
import type { Plugin } from '../../../../runtime/plugin-host/index.ts';
import { refuseUnhandledPlaces } from '../../schemas/placement.ts';

const link = { keyword: 'x-link' } as Plugin;
const linked = { type: 'string', 'x-link': { to: 'authors' } };
const code = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    return (e as { code: string }).code;
  }

  return 'none';
};

test('a plugin keyword on a plain field or an array item is handled', () => {
  const schema = { type: 'object', properties: { author: linked, tags: { type: 'array', items: linked } } };
  assert.equal(
    code(() => refuseUnhandledPlaces([link], nodes(schema))),
    'none',
  );
});

test('a plugin keyword inside a union arm or a dictionary value is unsupported', () => {
  const union = { type: 'object', properties: { a: { oneOf: [linked, { type: 'number' }] } } };
  const dictionary = { type: 'object', additionalProperties: linked };
  assert.equal(
    code(() => refuseUnhandledPlaces([link], nodes(union))),
    'unsupported',
  );
  assert.equal(
    code(() => refuseUnhandledPlaces([link], nodes(dictionary))),
    'unsupported',
  );
});
