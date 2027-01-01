import assert from 'node:assert/strict';
import { test } from 'vitest';
import { callIdentity } from '../identity.ts';

test('the identity of a call is its method and a digest of its arguments', () => {
  const id = callIdentity('commit', ['main', { message: 'm' }]);
  assert.match(id, /^commit [0-9a-f]{32}$/);
  assert.equal(callIdentity('commit', ['main', { message: 'm' }]), id);
  assert.notEqual(callIdentity('commit', ['main', { message: 'n' }]), id);
});

test('wait in the options of a method that takes it is not part of the identity', () => {
  const plain = callIdentity('migrate', ['main', [], {}]);
  assert.equal(callIdentity('migrate', ['main', [], { wait: false }]), plain);
  assert.equal(callIdentity('migrate', ['main', [], { wait: true }]), plain);
  assert.notEqual(callIdentity('migrate', ['main', [], { dry: true }]), plain);
});

test('setDefinition takes its options after the document when a name comes first', () => {
  const named = callIdentity('setDefinition', ['main', 'money', { type: 'number' }, {}]);
  assert.equal(callIdentity('setDefinition', ['main', 'money', { type: 'number' }, { wait: false }]), named);
  const built = callIdentity('setDefinition', ['main', { name: 'money' }, {}]);
  assert.equal(callIdentity('setDefinition', ['main', { name: 'money' }, { wait: false }]), built);
});

test('wait is part of the identity of a method that takes no options', () => {
  assert.notEqual(callIdentity('put', ['main', { wait: false }]), callIdentity('put', ['main', {}]));
});
