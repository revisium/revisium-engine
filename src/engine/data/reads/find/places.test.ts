import assert from 'node:assert/strict';
import { test } from 'node:test';
import { comparePaths, valuesAt } from './places.ts';

void test('paths order segment by segment, array indexes as numbers, a path before the paths below it', () => {
  const paths = [['lines', '10'], ['total'], ['lines', '2', 'amount'], ['lines', '2']];
  assert.deepEqual(paths.sort(comparePaths), [['lines', '2'], ['lines', '2', 'amount'], ['lines', '10'], ['total']]);
});

void test('a place through array items takes every item as a value of its own', () => {
  const data = { lines: [{ money: 1 }, { money: 2 }] };
  assert.deepEqual(valuesAt(data, { path: ['lines', '*', 'money'] }), [
    [['lines', '0', 'money'], 1],
    [['lines', '1', 'money'], 2],
  ]);
});

void test('a place under a recursion is found again a step deeper, at any depth', () => {
  const data = { node: { value: 1, child: { value: 2, child: { value: 3 } } } };
  const place = { path: ['node', 'value'], under: 1, every: [['child']] };
  assert.deepEqual(
    valuesAt(data, place).map(([path, v]) => [path.join('.'), v]),
    [
      ['node.value', 1],
      ['node.child.value', 2],
      ['node.child.child.value', 3],
    ],
  );
});
