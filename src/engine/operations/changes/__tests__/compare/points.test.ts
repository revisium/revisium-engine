import assert from 'node:assert/strict';
import { test } from 'vitest';
import { points, valueAt } from '../../compare/points.ts';

const none = () => false;

test('equal values have no points', () => {
  assert.deepEqual(points({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }, none), []);
});

test('objects are descended by key and arrays by position', () => {
  assert.deepEqual(points({ a: 1, b: { c: 2 } }, { a: 1, b: { c: 3 } }, none), [
    { path: ['b', 'c'], before: 2, after: 3 },
  ]);
  assert.deepEqual(points([1, 2], [1, 3, 4], none), [
    { path: ['1'], before: 2, after: 3 },
    { path: ['2'], after: 4 },
  ]);
});

test('absent and null differ', () => {
  assert.deepEqual(points({}, { a: null }, none), [{ path: ['a'], after: null }]);
});

test('a unit is one point', () => {
  assert.deepEqual(
    points({ u: { x: 1 } }, { u: { x: 2 } }, (p) => p.join() === 'u'),
    [{ path: ['u'], before: { x: 1 }, after: { x: 2 } }],
  );
});

test('an object against an array is one point', () => {
  assert.deepEqual(points({ a: {} }, { a: [] }, none), [{ path: ['a'], before: {}, after: [] }]);
});

test('the value at a path, absent below a scalar', () => {
  assert.equal(valueAt({ a: { b: 1 } }, ['a', 'b']), 1);
  assert.equal(valueAt({ a: 1 }, ['a', 'b']), undefined);
});
