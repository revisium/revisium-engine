import assert from 'node:assert/strict';
import { test } from 'vitest';
import { exact } from '../../compare/exact-numbers.ts';

test('JSON text is parsed as usual', () => {
  assert.deepEqual(exact('{"a":[1,2.5,"x",null]}'), { a: [1, 2.5, 'x', null] });
  assert.equal(exact(null), undefined);
});

test('a number a JavaScript number cannot hold stays its text', () => {
  assert.deepEqual(exact('{"big":12345678901234567890,"digits":0.12345678901234567890123}'), {
    big: '12345678901234567890',
    digits: '0.12345678901234567890123',
  });
});

test('trailing zeros of a fraction are no loss', () => {
  assert.deepEqual(exact('[1.50, 2.0, 100]'), [1.5, 2, 100]);
});

test('a point and trailing zeros are dropped together, other zeros kept', () => {
  assert.deepEqual(exact('[100.0, 10.500, 0.0]'), [100, 10.5, 0]);
});

test('a long fraction of zeros that does not end in zero is read in linear time', () => {
  const source = `0.${'0'.repeat(200_000)}1`;
  const started = performance.now();
  assert.equal(exact(`[${source}]`)[0], source);
  assert.ok(performance.now() - started < 1_000, 'read in under a second');
});
