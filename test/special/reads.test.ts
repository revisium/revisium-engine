// Regression and feature tests (counted apart): reads, the whole file. A read takes the caller's options as they are
// when each one is first needed, keeps its refusals first, and pages any size the baseline did.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Query } from '@revisium/engine';
import { closeAll, DB, engine, type Eng } from '../harness/db.ts';

after(closeAll);
const draft = { branch: 'main', at: 'draft' } as const;
const named = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: { name: { type: 'string' } },
};
const scores = {
  type: 'object',
  additionalProperties: false,
  required: ['scores'],
  properties: { scores: { type: 'array', items: { $ref: 'project:Score' } } },
};
const tooEarly = (key: string, options: object = {}) =>
  Object.defineProperty(options, key, {
    get() {
      throw new Error(`${key} read before the refusal`);
    },
  });
const notFound = (e: unknown) => (e as { code?: string }).code === 'not_found';

async function project(e: Eng, name: string) {
  const unique = `${name}-${Math.random().toString(36).slice(2, 8)}`;
  await e.createProject(unique);
  return e.project(unique);
}

void test('a query with a `count` field among its options still reads a page of rows', async () => {
  const p = await project(await engine(DB, { worker: false }), 'reads-count-field');
  await p.createTable('main', 'notes', named);
  await p.put('main', 'notes', 'reminder', { name: 'Call' });
  const options = { take: 1, count: {} } as Query;
  const page = await p.query(draft, 'notes', options);
  assert.deepEqual(
    page.items.map((r) => r.id),
    ['reminder'],
  );
});

void test('list refuses a missing table before it reads its options', async () => {
  const p = await project(await engine(DB, { worker: false }), 'reads-list-order');
  await assert.rejects(p.list(draft, 'missing-table', tooEarly('after')), notFound);
});

void test('search reads `host` only to choose the tables itself', async () => {
  const p = await project(await engine(DB, { worker: false }), 'reads-search-order');
  await assert.rejects(p.search(draft, 'call', tooEarly('host', { tables: ['missing-table'] })), notFound);
});

void test('find refuses a missing definition before it reads its options', async () => {
  const p = await project(await engine(DB, { worker: false }), 'reads-find-order');
  await assert.rejects(p.find(draft, 'MissingDefinition', tooEarly('limit')), notFound);
});

void test('a search of no tables reads nothing, whatever the scan limit', async () => {
  const p = await project(await engine(DB, { worker: false, scanLimit: NaN }), 'reads-no-tables');
  assert.deepEqual(await p.search(draft, 'call', { tables: [] }), { items: [] });
});

void test('find resumes from a cursor written as an object with the positions as keys', async () => {
  const p = await project(await engine(DB, { worker: false }), 'reads-object-cursor');
  await p.createDefinition('main', 'Score', { type: 'number' });
  await p.createTable('main', 'games', scores);
  await p.putMany('main', 'games', [
    { id: 'first-game', data: { scores: [1, 2] } },
    { id: 'second-game', data: { scores: [3] } },
  ]);
  const first = await p.find(draft, 'Score', { limit: 1 });
  const asObject = JSON.stringify({ ...JSON.parse(first.next!) });
  const rest = await p.find(draft, 'Score', { after: asObject });
  assert.deepEqual(
    rest.items.map((f) => [f.id, f.path, f.value]),
    [
      ['first-game', ['scores', '1'], 2],
      ['second-game', ['scores', '0'], 3],
    ],
  );
});

// The first batch of rows holds as many values as the page, the second one many more: the page takes them in
// batches, never as one argument list.
void test('find pages a table whose second batch of rows holds more values than a call can take at once', async () => {
  const p = await project(await engine(DB, { worker: false, scanLimit: 1_000_000 }), 'reads-large-page');
  const limit = 60_000;
  await p.createDefinition('main', 'Score', { type: 'number' });
  await p.createTable('main', 'games', scores);
  for (let i = 0; i <= limit; i += 2000) {
    const ids = Array.from({ length: Math.min(2000, limit + 1 - i) }, (_, j) => i + j);
    const rows = ids.map((n) => ({ id: `game-${String(n).padStart(6, '0')}`, data: { scores: n === 0 ? [] : [1] } }));
    await p.putMany('main', 'games', rows);
  }
  await p.put('main', 'games', 'last-game', { scores: Array.from({ length: 70_000 }, () => 2) });
  const page = await p.find(draft, 'Score', { limit });
  assert.equal(page.items.length, limit);
  assert.ok(page.next);
});
