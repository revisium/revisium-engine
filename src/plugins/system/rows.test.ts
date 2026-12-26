import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SystemField } from './fields.ts';
import { showSystemFields, stripSystemFields } from './rows.ts';

const created: SystemField = { kind: 'createdAt', keys: ['created'], projectedDepth: 1 };
const stamp: SystemField = { kind: 'updatedAt', keys: ['meta', 'stamp', 'at'], projectedDepth: 2 };
const version: SystemField = { kind: 'version', keys: ['meta', 'v'], projectedDepth: 2 };

void test('a write drops a system field at the depth it is projected from, a sent value or not', () => {
  const data = { title: 'a', created: 'sent', meta: { stamp: { at: 'sent' }, note: 'kept' } };
  assert.deepEqual(stripSystemFields(data, [created, stamp]), { title: 'a', meta: { note: 'kept' } });
  assert.deepEqual(stripSystemFields({ title: 'a' }, [created]), { title: 'a' });
});

void test('a read shows the facts of the row version: the columns, and the version token', () => {
  const row = { id: 'r1', data: { meta: {} }, version: 'v1', created: 'c1', updated: 'u1' };
  assert.deepEqual(showSystemFields(row, [created, stamp, version]).data, {
    created: 'c1',
    meta: { stamp: { at: 'u1' }, v: 'v1' },
  });
});

void test('a read shows a nested system field only when its parent object is there', () => {
  const row = { id: 'r1', data: { meta: null }, created: 'c1', updated: 'u1' };
  assert.deepEqual(showSystemFields(row, [created, stamp]).data, { meta: null, created: 'c1' });
});
