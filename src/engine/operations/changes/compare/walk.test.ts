import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batchSize, firstOf, following, past, ONE_SIDED } from './walk.ts';

const ranges = [
  { ancestor: 1, lo: '10', hi: '20' },
  { ancestor: 2, lo: '30', hi: '40' },
];
const sided = [{ tbl: 't', branch: 1, rev: '5' }];
const MAX = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

void test('the walk starts at the rows of the first range', () => {
  assert.deepEqual(firstOf({ ranges, sided }), { ancestor: 1, pass: 0, after: ['10', MAX, ''] });
  assert.equal(firstOf({ ranges: [], sided: [] }), null);
  assert.equal(firstOf({ ranges: [], sided })?.pass, ONE_SIDED);
});

void test('rows, removals, the next range, then the one-sided tables', () => {
  const walk = { ranges, sided };
  const rows = firstOf(walk)!;
  const removals = following(walk, rows)!;
  assert.deepEqual(removals, { ancestor: 1, pass: 1, after: ['10', MAX] });
  const next = following(walk, removals)!;
  assert.deepEqual(next, { ancestor: 2, pass: 0, after: ['30', MAX, ''] });
  const last = following(walk, following(walk, next)!)!;
  assert.equal(last.pass, ONE_SIDED);
  assert.equal(following(walk, last), null);
  assert.equal(following({ ranges, sided: [] }, { ancestor: 2, pass: 1, after: [] }), null);
});

void test('a position moves past a candidate by the key of its pass', () => {
  const c = { seq: '12', tbl: 'tb', id: 'r', uid: 'u', newest: true };
  assert.deepEqual(past({ ancestor: 1, pass: 0, after: [] }, c).after, ['12', 'tb', 'r']);
  assert.deepEqual(past({ ancestor: 1, pass: 1, after: [] }, c).after, ['12', 'u']);
  assert.deepEqual(past({ ancestor: -1, pass: ONE_SIDED, after: [] }, c).after, ['tb', 'r']);
});

void test('the next batch follows the yield seen so far', () => {
  assert.equal(batchSize(11, 0, 0), 11);
  assert.equal(batchSize(5, 10, 0), 40);
  assert.equal(batchSize(5, 10, 2), 25);
});
