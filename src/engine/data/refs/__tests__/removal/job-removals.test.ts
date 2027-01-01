import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { Ctx, Found } from '../../../../runtime/plugin-host/index.ts';
import type { Edges } from '../../edges.ts';
import type { Write } from '../../hooks/types.ts';
import { refuseOrRepairRemoved } from '../../removal/job-removals.ts';

const uid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [GONE, LIVE, A, B, C, D] = [1, 2, 3, 4, 5, 6].map(uid);
const edge = (table: string, field: string) => ({ table, on: 'clear', keys: [field], path: field, uid: table, field });
const gone = { sql: { text: 'select 1', values: [] } as never };

// A store whose rows the writes change: `byUid` answers from the rows as they are now.
function store(rows: Found[], holders: { table: string; id: string; uid: string }[]) {
  const now = new Map(rows.map((r) => [r.uid, r]));
  const ctx = {
    store: {
      removedReferrers: async () => ({ rows: holders.length, subjects: [], first: null, holders }),
      byUid: async (uids: string[]) => uids.flatMap((u) => now.get(u) ?? []),
      removedAmong: async (_gone: unknown, uids: string[]) => uids.filter((u) => u === GONE),
    },
  } as unknown as Ctx;
  return { ctx, now };
}

const found = (u: string, id: string, data: object) => ({ uid: u, tbl: 't', id, data }) as Found;

// The decision read four holders. A is gone and B renamed by the write; the hooks of the accounts' write give C a live
// author; storage writes D's row of the two books asked. The job repairs from the rows as they are just before each
// table's write and counts only the uids storage returned.
test('a job reads each table of holders just before its write and counts the uids storage wrote', async () => {
  const { ctx, now } = store(
    [
      found(A, 'a', { owner: GONE }),
      found(B, 'b2', { owner: GONE }),
      found(C, 'c', { author: GONE, label: 'old' }),
      found(D, 'd', { author: GONE, label: 'old' }),
    ],
    [
      { table: 'accounts', id: 'a', uid: A },
      { table: 'accounts', id: 'b', uid: B },
      { table: 'books', id: 'c', uid: C },
      { table: 'books', id: 'd', uid: D },
    ],
  );
  now.set(A, { ...now.get(A)!, id: null as never });
  const writes: { name: string; rows: unknown[] }[] = [];
  const write: Write = async (_ctx, parts) => {
    writes.push(...parts);
    if (parts[0].name === 'accounts') {
      now.set(C, found(C, 'c', { author: LIVE, label: 'new' }));
      return parts[0].rows.map((r) => r.uid!);
    }
    return [D];
  };
  const edges = { into: async () => [edge('accounts', 'owner'), edge('books', 'author')] } as unknown as Edges;
  const repaired = await refuseOrRepairRemoved({ edges, write }, ctx, { name: 'authors', gone }, ['x']);
  assert.deepEqual(writes, [
    { name: 'accounts', rows: [{ id: 'b2', uid: B, data: { owner: null } }] },
    { name: 'books', rows: [{ id: 'd', uid: D, data: { author: null, label: 'old' } }] },
  ]);
  assert.deepEqual(repaired, ['x', B, D]);
});

// A replay passes its own removed uids: the predicate uses them, no membership read.
test("a replay's repair holds its own removed uids, without asking the store", async () => {
  const { ctx } = store([found(C, 'c', { author: GONE })], [{ table: 'books', id: 'c', uid: C }]);
  (ctx.store as { removedAmong: unknown }).removedAmong = async () => assert.fail('no membership read');
  const write: Write = async (_ctx, parts) => parts[0].rows.map((r) => r.uid!);
  const edges = { into: async () => [edge('books', 'author')] } as unknown as Edges;
  const among = { ...gone, among: [GONE] };
  assert.deepEqual(await refuseOrRepairRemoved({ edges, write }, ctx, { name: 'authors', gone: among }, []), [C]);
});
