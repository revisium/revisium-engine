import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { storedPolicy, valid } from './policy.ts';

void test('a policy takes positive integer counts and keepWithin in hours or days', () => {
  const policy = { keepLast: 3, keepDaily: 7, keepWithin: '12h' };
  assert.equal(valid(policy), policy);
  for (const bad of [
    {},
    { keepLast: 0 },
    { keepLast: 1.5 },
    { keepWithin: '0d' },
    { keepWithin: '2w' },
    { keepSome: 1 },
  ]) {
    assert.throws(() => valid(bad as never), { code: 'unsupported' });
  }
});

void test('a policy is stored as JSON, off as it is, none as null; a policy that is not one is refused', () => {
  assert.equal(storedPolicy({ keepLast: 2 }), '{"keepLast":2}');
  assert.equal(storedPolicy('off'), '"off"');
  assert.equal(storedPolicy(null), null);
  assert.throws(() => storedPolicy({ keepLast: -1 }), { code: 'unsupported' });
});
