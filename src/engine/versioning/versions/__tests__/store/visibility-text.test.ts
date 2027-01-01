import assert from 'node:assert/strict';
import { test } from 'vitest';
import { seen } from '../../store/visibility-text.ts';

test('the text form of visibility names the reader as given, with no parameter of its own', () => {
  const text = seen('v', 'g.branch', '$1');
  assert.ok(text.includes('visible(v.uid, v.seq, g.branch, $1)'));
  assert.ok(text.includes('least(l.upto, $1)) from lineage l where l.branch = g.branch'));
  assert.ok(!text.includes('$2'));
});
