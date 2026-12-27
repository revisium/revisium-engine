// Regression and feature tests (counted apart): the caches that grow with schema versions are bounded. The formulas
// plugin keeps at most 1,000 graphs (one per set of table versions). Past that, the oldest goes. The engine's validators:
// src/engine/data/tables/schemas/schemas.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { graph, graphs } from '../../src/plugins/formulas/formulas.ts';

void test('formulas: after 1,100 sets of table versions the plugin keeps 1,000 graphs', () => {
  for (let i = 0; i < 1100; i++) graph({ ts: [], key: `world-${i}`, link: () => undefined });
  assert.equal(graphs.size, 1000);
});
