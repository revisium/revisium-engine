import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exact } from './exact.ts';

void test('JSON text is parsed as usual', () => {
  assert.deepEqual(exact('{"a":[1,2.5,"x",null]}'), { a: [1, 2.5, 'x', null] });
  assert.equal(exact(null), undefined);
});

void test('a number a JavaScript number cannot hold stays its text', () => {
  assert.deepEqual(exact('{"big":12345678901234567890,"digits":0.12345678901234567890123}'), {
    big: '12345678901234567890',
    digits: '0.12345678901234567890123',
  });
});

void test('trailing zeros of a fraction are no loss', () => {
  assert.deepEqual(exact('[1.50, 2.0, 100]'), [1.5, 2, 100]);
});
