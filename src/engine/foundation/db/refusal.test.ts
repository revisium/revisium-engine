import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refusal } from './refusal.ts';

void test('a unique violation on a project or a branch is a name taken', () => {
  assert.equal(refusal({ code: '23505', table: 'project', message: 'dup' })?.code, 'exists');
  assert.equal(refusal({ code: '23505', table: 'branch', message: 'dup' })?.code, 'exists');
});

void test('a unique violation on any other table is a conflict of two writers', () => {
  const e = refusal({ code: '23505', table: 'ver', message: 'duplicate key' });
  assert.equal(e?.code, 'conflict');
  assert.equal(e?.message, 'duplicate key');
});

void test('a commit message over the check of rev is invalid data', () => {
  assert.equal(refusal({ code: '23514', table: 'rev', message: 'check' })?.code, 'invalid_data');
});

void test('any other database error is not a refusal', () => {
  assert.equal(refusal({ code: '23514', table: 'ver', message: 'check' }), undefined);
  assert.equal(refusal({ code: '23503', table: 'request', message: 'fk' }), undefined);
  assert.equal(refusal({ message: 'boom' }), undefined);
});
