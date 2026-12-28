import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readers } from './readers.ts';

void test('a table is stale with every table that reads it, through others too, each once', () => {
  const edges = [
    { table: 'orders', hops: [{ from: 'orders', path: 'customer', to: 'customers' }] },
    { table: 'invoices', hops: [{ from: 'invoices', path: 'order', to: 'orders' }] },
    { table: 'totals', hops: [], back: { table: 'invoices', link: 'total' } },
    { table: 'notes', hops: [{ from: 'notes', path: 'tag', to: 'tags' }] },
  ];
  assert.deepEqual([...readers(edges, 'customers')], ['customers', 'orders', 'invoices', 'totals']);
  assert.deepEqual([...readers(edges, 'totals')], ['totals']);
});
