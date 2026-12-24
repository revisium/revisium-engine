// Regression and feature tests (counted apart): the caches that grow with schema versions are bounded. An engine keeps
// at most 1,000 validators (one per resolved document); the formulas plugin keeps at most 1,000 graphs (one per set of
// table versions). Past that, the oldest goes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Schemas } from '../../src/engine/features/schema/catalog.ts';
import { graph, graphs } from '../../src/plugins/formulas/formulas.ts';

void test('validators: after 1,100 distinct schema documents an engine keeps 1,000 validators, and Ajv drops the rest', () => {
  const schemas = new Schemas([]);
  const save = (from: number, to: number) => {
    for (let i = from; i < to; i++)
      schemas.treeOf({ type: 'object', properties: { [`f${i}`]: { type: 'string' } } }, {});
  };
  const ajvCache = () => (schemas as any).ajv._cache.size as number; // Ajv keeps each schema object it compiled
  save(0, 1000);
  const full = ajvCache();
  save(1000, 1100);
  assert.equal(schemas.compiled.size, 1000);
  assert.equal(ajvCache(), full, 'an evicted validator leaves Ajv too');
});

void test('formulas: after 1,100 sets of table versions the plugin keeps 1,000 graphs', () => {
  for (let i = 0; i < 1100; i++) graph({ ts: [], key: `world-${i}`, link: () => undefined });
  assert.equal(graphs.size, 1000);
});
