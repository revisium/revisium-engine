import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ctx } from '../../runtime/plugin-host/index.ts';
import type { Edges } from './edges.ts';
import { refuseOrRepairRemoved } from './removed.ts';

const GONE = '00000000-0000-4000-8000-000000000001';
const [A, B, C] = ['a', 'b', 'c'].map((x) => `00000000-0000-4000-8000-00000000000${x}`);
const edge = { table: 'books', on: 'clear', keys: ['author'], path: 'author', uid: 'tb', field: 'author' };

// The decision read three holders; by the write, A is gone and B was renamed to `b2`: the job writes B and C by uid and
// counts only them.
void test('a job writes its holders by uid and counts the uids it wrote', async () => {
  const writes: { name: string; rows: { id: string; uid?: string; data: unknown }[] }[] = [];
  const ctx = {
    store: {
      removedReferrers: async () => ({
        rows: 3,
        subjects: [],
        first: null,
        holders: [A, B, C].map((uid, i) => ({ table: 'books', id: ['a', 'b', 'c'][i], uid })),
      }),
      byUid: async () => [
        { uid: A, tbl: 'tb', id: null, data: null },
        { uid: B, tbl: 'tb', id: 'b2', data: { author: GONE } },
        { uid: C, tbl: 'tb', id: 'c', data: { author: GONE } },
      ],
      removedAmong: async (_gone: unknown, uids: string[]) => uids.filter((u) => u === GONE),
    },
  } as unknown as Ctx;
  const edges = { into: async () => [edge] } as unknown as Edges;
  const write = async (_ctx: Ctx, parts: (typeof writes)[number][]) => {
    writes.push(...parts);
    return 0;
  };
  const gone = { text: 'select 1', values: [] } as never;
  const repaired = await refuseOrRepairRemoved({ edges, write }, ctx, { name: 'authors', gone }, ['x']);
  assert.deepEqual(repaired, ['x', B, C]);
  assert.deepEqual(writes, [
    {
      name: 'books',
      rows: [
        { id: 'b2', uid: B, data: { author: null } },
        { id: 'c', uid: C, data: { author: null } },
      ],
    },
  ]);
});
