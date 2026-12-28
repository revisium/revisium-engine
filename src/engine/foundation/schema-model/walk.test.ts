import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nodes } from './walk.ts';

const object = (properties: object, more = {}) => ({ type: 'object', properties, ...more });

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
