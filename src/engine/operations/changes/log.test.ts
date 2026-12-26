import assert from 'node:assert/strict';
import { test } from 'node:test';
import { logOps, stepsAfter } from './log.ts';

const step = (g: string) => ({ g, ops: [{ op: 'remove' as const, path: [g] }] });

void test('the steps of a log after its prefix', () => {
  assert.deepEqual(stepsAfter([step('1')], [step('1'), step('2')]), [step('2')]);
  assert.deepEqual(stepsAfter(undefined, [step('1')]), [step('1')]);
  assert.deepEqual(stepsAfter([step('1')], [step('1')]), []);
});

void test('logs that diverged have no steps after', () => {
  assert.equal(stepsAfter([step('1')], [step('2')]), null);
  assert.equal(stepsAfter([step('1'), step('2')], [step('1')]), null);
});

void test('the ops of a log in step order', () => {
  assert.deepEqual(logOps([step('1'), step('2')]), [...step('1').ops, ...step('2').ops]);
  assert.deepEqual(logOps(null), []);
});
