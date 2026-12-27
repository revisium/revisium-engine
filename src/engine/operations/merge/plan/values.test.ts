import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mergeId, mergeValue, mergeVersions, type Deciding } from './values.ts';

const deciding = (theirs: boolean, byKey = (_path: string[]) => true) => {
  const conflicts: string[][] = [];
  const m: Deciding = {
    byKey,
    decide: (path = []) => {
      conflicts.push(path);
      return theirs;
    },
  };
  return { m, conflicts };
};

void test('a field changed on one side takes that side; fields of both sides merge by key', () => {
  const { m, conflicts } = deciding(false);
  const merged = mergeValue(m, { base: { a: 1, b: 1 }, our: { a: 2, b: 1 }, their: { a: 1, b: 3, c: 4 } });
  assert.deepEqual(merged, { a: 2, b: 3, c: 4 });
  assert.deepEqual(conflicts, []);
});

void test('a key one side removed is removed unless the other changed it', () => {
  const { m } = deciding(false);
  assert.deepEqual(mergeValue(m, { base: { a: 1, b: 1 }, our: { a: 1 }, their: { a: 2, b: 1 } }), { a: 2 });
});

void test('a field changed both ways is decided at its path; one value is never merged by key', () => {
  const field = deciding(true);
  assert.deepEqual(mergeValue(field.m, { base: { p: 1 }, our: { p: 2 }, their: { p: 3 } }), { p: 3 });
  assert.deepEqual(field.conflicts, [['p']]);
  const unit = deciding(false, (path) => path.length === 0);
  assert.deepEqual(mergeValue(unit.m, { base: { u: { a: 1 } }, our: { u: { a: 2 } }, their: { u: { b: 1 } } }), {
    u: { a: 2 },
  });
  assert.deepEqual(unit.conflicts, [['u']]);
});

void test('a rename on one side wins; two different renames are decided', () => {
  const { m, conflicts } = deciding(false);
  assert.equal(mergeId(m, { base: 'a', our: 'a', their: 'b' }), 'b');
  assert.equal(mergeId(m, { base: 'a', our: 'c', their: 'b' }), 'c');
  assert.deepEqual(conflicts, [[]]);
});

void test('a row removed on one side and changed on the other is decided; the source dropping mine is too', () => {
  const removed = deciding(false);
  const base = { id: 'x', data: { a: 1 } };
  assert.deepEqual(mergeVersions(removed.m, { base, our: { id: 'x', data: { a: 2 } }, their: null }, false), {
    id: 'x',
    data: { a: 2 },
  });
  assert.deepEqual(removed.conflicts, [[]]);
  const dropped = deciding(true);
  assert.equal(mergeVersions(dropped.m, { base, our: base, their: null }, true), null);
  assert.deepEqual(dropped.conflicts, [[]]);
});
