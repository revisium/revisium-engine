import { strict as assert } from 'node:assert';
import { test } from 'vitest';
import { passesOf } from '../../import/plan.ts';

test('the passes of an import of 300,000 tables are planned whole: no list is spread into a call', () => {
  const tables = Array.from({ length: 300_000 }, (_, i) => ({ tbl: `uid-${i}`, name: `t${i}` }));
  const m = { format: 'revisium.export', version: 1, parts: [] };
  const sets = { loaded: [], migrated: tables, fresh: [], written: tables };
  const passes = passesOf(m, { dir: '', digest: '', mirror: true }, sets);
  assert.equal(passes.length, 2 * tables.length + 5);
  assert.equal(passes[tables.length].step, 'schemas');
  assert.deepEqual(
    passes.slice(-4).map((p) => p.step),
    ['remove', 'drain', 'unstage', 'report'],
  );
});
