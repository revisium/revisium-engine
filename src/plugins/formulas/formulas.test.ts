import assert from 'node:assert/strict';
import { test } from 'node:test';
import { graph, graphs } from './formulas.ts';

void test('formulas: after 1,100 sets of table versions the plugin keeps 1,000 graphs', () => {
  for (let i = 0; i < 1100; i++) {
    graph({ ts: [], key: `world-${i}`, link: () => undefined });
  }
  assert.equal(graphs.size, 1000);
});
