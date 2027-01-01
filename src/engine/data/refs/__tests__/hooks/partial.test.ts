import assert from 'node:assert/strict';
import { test } from 'vitest';
import { nodes } from '../../../../foundation/schema-model/index.ts';
import type { Ctx, Moved, Plugin } from '../../../../runtime/plugin-host/index.ts';
import { Edges } from '../../edges.ts';
import { checkPartial } from '../../hooks/partial.ts';

const fieldRef = { keyword: 'x-field', edge: 'field' } as Plugin;
const column = (id: string) => ({ type: 'string', 'x-id': id, 'x-field': { of: 'source', onRemove: 'clear' } });
const views = {
  name: 'views',
  uid: 'T',
  nodes: nodes({
    type: 'object',
    properties: { source: { type: 'string' }, first: column('c1'), second: column('c2') },
  }),
};
const gone = { source: 'T', first: 'T/gone', second: 'T/gone' };

// A store at the point: the moved row, one other row per field reference holding a field no table has.
function storeAt(calls: string[]) {
  return {
    byUid: async (uids: string[]) => {
      calls.push('byUid');
      return uids.map((uid) => ({ uid, tbl: 'T', id: uid, data: gone }));
    },
    byValue: async (_: string, paths: string[]) => [
      { uid: `u-${paths[0]}`, tbl: 'T', id: `held-${paths[0]}`, data: gone },
    ],
    absent: async () => [],
    names: async () => [],
    referrers: async () => [],
  };
}

test('a partial check reads the moved rows of a table once for all its checks, and names the gaps field by field', async () => {
  const calls: string[] = [];
  const ctx = {
    q: { query: async () => ({ rows: [] }) },
    p: { branch: 1, rev: '1' },
    tables: async () => [views],
    store: storeAt(calls),
  } as unknown as Ctx;
  const moved: Moved[] = [{ table: 'views', tbl: 'T', uid: 'r1', id: 'r1', was: 'r1' }];
  await assert.rejects(
    checkPartial(new Edges([fieldRef]), ctx, moved, ctx),
    (e: { code: string; subjects: unknown }) => {
      assert.equal(e.code, 'incomplete_selection');
      assert.deepEqual(e.subjects, [
        { table: 'views' },
        { table: 'views', id: 'held-source' },
        { table: 'views' },
        { table: 'views', id: 'held-source' },
      ]);
      return true;
    },
  );
  assert.deepEqual(calls, ['byUid']);
});
