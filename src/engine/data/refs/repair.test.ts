import assert from 'node:assert/strict';
import { test } from 'node:test';
import { repair } from './repair.ts';

const holds = (v: unknown) => v === 'gone' || (v as { row?: unknown } | null)?.row === 'gone';

void test('clear sets every reference to a removed row to null', () => {
  const data = { author: 'gone', editor: 'kept' };
  assert.deepEqual(repair(holds)(data, { on: 'clear', keys: ['author'] }), { author: null, editor: 'kept' });
});

void test('remove-item drops the array item holding the reference, also when it sits inside the item', () => {
  const tags = { tags: ['kept', 'gone', 'kept'] };
  assert.deepEqual(repair(holds)(tags, { on: 'remove-item', keys: ['tags', '*'] }), { tags: ['kept', 'kept'] });
  const lines = { lines: [{ details: { author: 'gone' } }, { details: { author: 'kept' } }] };
  assert.deepEqual(repair(holds)(lines, { on: 'remove-item', keys: ['lines', '*', 'details', 'author'] }), {
    lines: [{ details: { author: 'kept' } }],
  });
});
