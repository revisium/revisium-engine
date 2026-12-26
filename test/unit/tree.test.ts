// kit/tree.ts: the identity rule (`identify`: a node keeps its x-id, a new node gets one; x-order and required follow a
// renamed member) and the walk over definitions (`nodes` with refs: local and catalog refs, x-with, the recursion guard).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identify, nodes } from '../../src/engine/foundation/schema-model/tree.ts';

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

void test('walk with refs: catalog and local refs resolve in their own documents, x-with binds a param, recursion only in own $defs', () => {
  const slots = { 'x-params': { properties: { currency: { 'x-slot': true } } } };
  const money: any = object({ amount: { type: 'number' }, currency: { type: 'string', 'x-param': 'currency' } }, slots);
  const refs = { 'project:Money': money };
  const priced = object(
    {
      price: { $ref: 'project:Money', 'x-with': { currency: { type: 'string', enum: ['EUR'] } } },
      lines: { type: 'array', items: { $ref: '#/$defs/Line' } },
    },
    { $defs: { Line: object({ qty: { type: 'integer' } }) } },
  );
  const walked = nodes(priced, refs).map((n) => [n.path?.join('.'), n.owner ?? '', n.schema.enum ?? n.schema.type]);
  assert.deepEqual(walked, [
    ['', '', 'object'],
    ['price', 'project:Money', 'object'],
    ['price.amount', 'project:Money', 'number'],
    ['price.currency', 'project:Money', ['EUR']],
    ['lines', '', 'array'],
    ['lines.*', '', 'object'],
    ['lines.*.qty', '', 'integer'],
  ]);
  assert.equal(money.properties.currency.type, 'string', 'binding works on a copy');
  const tree = object(
    { children: { type: 'array', items: { $ref: '#/$defs/Node' } } },
    { $defs: { Node: object({ children: { type: 'array', items: { $ref: '#/$defs/Node' } } }) } },
  );
  assert.equal(nodes(tree, {}).filter((n) => n.loop).length, 1, 'a recursive local ref is a leaf');
  const looped = { 'project:Node': object({ next: { $ref: 'project:Node' } }) };
  assert.throws(() => nodes({ $ref: 'project:Node' }, looped), { code: 'invalid_data', message: /recursive/ });
  assert.throws(() => nodes({ $ref: 'project:Unknown' }, {}), { code: 'dangling_ref', message: /unknown \$ref/ });
});
