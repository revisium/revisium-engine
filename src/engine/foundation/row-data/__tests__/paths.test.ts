import assert from 'node:assert/strict';
import { test } from 'vitest';
import { followOps } from '../paths.ts';

test('followOps: a path moves with its field and ends with its removal', () => {
  const ops = [
    { op: 'move', path: ['customer'], to: ['buyer'] },
    { op: 'remove', path: ['lines'] },
  ] as any;
  assert.deepEqual(followOps(['customer', 'name'], ops), ['buyer', 'name']);
  assert.equal(followOps(['lines', '*', 'qty'], ops), null);
});
