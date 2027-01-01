import assert from 'node:assert/strict';
import { test } from 'vitest';
import { Receipt } from '../../file/receipt.ts';
import { refuseTakenKey } from '../../upload/taken-key.ts';

const receipt = new Receipt('f-1', { size: 5, hash: 'sha256:aa', fileName: 'a.jpg' });
const same = { size: 5, hash: 'sha256:aa', fileName: 'b.jpg' };
const other = { size: 6, hash: 'sha256:aa' };

test('a key is free when every description and hold has the same bytes and it is not freed', () => {
  assert.doesNotThrow(() => refuseTakenKey(receipt, [same], [same], false));
});

test('other bytes than described, other bytes than held, or a freed key: exists', () => {
  const refusal = (message: RegExp) => ({ code: 'exists', message });

  assert.throws(() => refuseTakenKey(receipt, [other], [same], true), refusal(/not the one described/));
  assert.throws(() => refuseTakenKey(receipt, [same], [same, other], true), refusal(/held with another hash or size/));
  assert.throws(() => refuseTakenKey(receipt, [], [], true), refusal(/being deleted by the host/));
});
