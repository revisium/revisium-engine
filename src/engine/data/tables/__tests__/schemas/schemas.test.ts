import assert from 'node:assert/strict';
import { test } from 'vitest';
import { Schemas } from '../../schemas/schemas.ts';

test('validators: after 1,100 distinct schema documents an engine keeps 1,000 validators, and Ajv drops the rest', () => {
  const schemas = new Schemas([]);
  const save = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      schemas.treeOf({ type: 'object', properties: { [`f${i}`]: { type: 'string' } } }, {});
    }
  };
  // Ajv keeps each schema object it compiled.
  const ajvCache = () => (schemas as any).ajv._cache.size as number;
  save(0, 1000);
  const full = ajvCache();
  save(1000, 1100);
  assert.equal(schemas.compiled.size, 1000);
  assert.equal(ajvCache(), full, 'an evicted validator leaves Ajv too');
});
