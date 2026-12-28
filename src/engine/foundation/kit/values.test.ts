import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changed, get, graft, map, set } from './values.ts';

void test('path helpers: get, set, map over array items, graft, changed', () => {
  const order = { customer: { name: 'Ann' }, lines: [{ qty: 1 }, { qty: 2 }] };
  assert.equal(get(order, ['customer', 'name']), 'Ann');
  assert.equal(get(order, ['customer', 'missing-field', 'x']), undefined);
  assert.deepEqual(set({}, ['customer', 'name'], 'Bob'), { customer: { name: 'Bob' } });
  const quantities = map(order, ['lines', '*', 'qty'], (qty, at) => `${at.join('.')}=${qty}`);
  assert.deepEqual(quantities.lines, [{ qty: 'lines.0.qty=1' }, { qty: 'lines.1.qty=2' }]);
  assert.deepEqual(
    map(order, ['missing-field', 'x'], () => 'set'),
    order,
    'an absent place stays absent',
  );
  assert.deepEqual(graft({ customer: { name: 'Ann' } }, { customer: {} }, ['customer', 'name']), { customer: {} });
  assert.deepEqual(changed(order, { ...order, customer: { name: 'Bob' }, note: 'n' }), [
    ['customer', 'name'],
    ['note'],
  ]);
  assert.deepEqual(changed(order, { ...order, lines: [] }), [['lines']], 'an array is one value');
});
