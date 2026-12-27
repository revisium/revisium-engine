import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advance } from './groups.ts';
import type { Group } from './store/chunks.ts';

const group = (): Group => ({ lo: '1', hi: '9', pass: 0, cursor: null });

void test('a full chunk moves the cursor within its pass', () => {
  const g = group();
  assert.equal(advance(g, ['2', 'a']), true);
  assert.deepEqual(g, { ...group(), cursor: ['2', 'a'] });
});

void test('a walked first pass starts the second at its beginning', () => {
  const g = { ...group(), cursor: ['2', 'a'] };
  assert.equal(advance(g, null), true);
  assert.deepEqual(g, { ...group(), pass: 1, cursor: null });
});

void test('a walked second pass ends the walk and leaves the group as it was', () => {
  const g = { ...group(), pass: 1, cursor: ['3', 'u'] };
  assert.equal(advance(g, null), false);
  assert.deepEqual(g, { ...group(), pass: 1, cursor: ['3', 'u'] });
});
