import assert from 'node:assert/strict';
import { test } from 'node:test';
import { holds, keysOf, skeleton, valueAt } from './pointers.ts';

void test('a pointer names schema keys: an array index or "-" is any item, escapes are undone', () => {
  assert.deepEqual(keysOf('/lines/3/a~1b/-/c~0d'), ['lines', '*', 'a/b', '*', 'c~d']);
  assert.deepEqual(keysOf(''), []);
});

void test('a value placed at a path and read back from the first item of each array', () => {
  const row = skeleton(['lines', '*', 'tag'], 'sf');
  assert.deepEqual(row, { lines: [{ tag: 'sf' }] });
  assert.equal(valueAt(row, ['lines', '*', 'tag']), 'sf');
  assert.equal(holds(row, ['lines', '*', 'tag']), true);
  assert.equal(holds({ lines: [{ tag: null }] }, ['lines', '*', 'tag']), false);
});
