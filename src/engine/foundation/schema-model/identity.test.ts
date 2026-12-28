import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identify } from './identity.ts';
import { nodes } from './walk.ts';

const idOf = (n: { schema: any }) => n.schema['x-id'];
const object = (properties: object, more = {}) => ({ type: 'object', properties, ...more });

void test('identity: kept ids stay, new nodes get one, two nodes with one id and "?" in a $defs name are refused', () => {
  const stored = identify(object({ title: { type: 'string' }, author: object({ name: { type: 'string' } }) }));
  const ids = nodes(stored).map(idOf);
  assert.equal(new Set(ids).size, 4, 'every node has its own id');
  assert.deepEqual(stored['x-order'], ['title', 'author']);
  assert.deepEqual(nodes(identify(stored, stored)).map(idOf), ids, 'an id given is kept');
  const added = identify({ ...stored, properties: { ...stored.properties, year: { type: 'integer' } } }, stored);
  assert.ok(added.properties.year['x-id'] && !ids.includes(added.properties.year['x-id']), 'a new node: a new id');
  const twice = { ...stored, properties: { ...stored.properties, subtitle: stored.properties.title } };
  assert.throws(() => identify(twice), { code: 'invalid_data', message: /two nodes/ });
  assert.throws(() => identify({ ...object({}), $defs: { 'Name?1': object({}) } }), { code: 'invalid_data' });
});

void test('identity: a renamed member keeps its place in x-order and in required (found by its x-id in the old document)', () => {
  const stored = identify(
    object({ title: { type: 'string' }, year: { type: 'integer' } }, { required: ['title', 'year'] }),
  );
  const { title, ...rest } = stored.properties;
  const renamed = identify({ ...stored, properties: { name: title, ...rest } }, stored);
  assert.deepEqual(renamed['x-order'], ['name', 'year']);
  assert.deepEqual(renamed.required, ['name', 'year']);
  const reordered = identify({ ...stored, 'x-order': ['year', 'missing-field'] }, stored);
  assert.deepEqual(reordered['x-order'], ['year', 'title'], 'listed members that exist, then the rest');
});
