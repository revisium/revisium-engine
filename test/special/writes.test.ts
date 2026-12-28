// Regression and feature tests (counted apart): row writes, the whole file. A write reads the caller's options and
// entries when each is first needed, keeps its refusals first, takes an expectation only as the options' own property,
// and counts the rows it wrote before the plugins' `before` hooks see them.
import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import create, { EngineError, type Batch, type Plugin } from '@revisium/engine';
import { closeAll, DB, engine, PLUGINS, type Eng } from '../harness/db.ts';

after(closeAll);
const opened: Eng[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((e) => e.close()));
});
const draft = { branch: 'main', at: 'draft' } as const;
const named = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: { name: { type: 'string' } },
};
const tagged = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'tags'],
  properties: {
    title: { type: 'string' },
    tags: { type: 'array', items: { $ref: 'builtin:Link', 'x-with': { to: 'tags', onRemove: 'remove-item' } } },
  },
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

// An engine with plugins of a test's own, closed when the test ends.
async function withPlugins(plugins: Plugin[]) {
  await engine(DB, { worker: false }); // the database, made if missing
  const e: Eng = create(DB, [...PLUGINS, ...plugins], { worker: false });
  opened.push(e);
  await e.init();
  return e;
}

void test('a batch removes each entry’s rows under the table it named when they were read', async () => {
  const p = await project(await engine(DB, { worker: false }), 'writes-batch-name');
  await p.createTable('main', 'tags', named);
  await p.createTable('main', 'notes', tagged);
  await p.createTable('main', 'other', named);
  await p.put('main', 'tags', 'sf', { name: 'SF' });
  await p.put('main', 'notes', 'monday', { title: 'Monday', tags: ['sf'] });
  const removal = { table: 'tags', remove: [{ id: 'sf' }] };
  let reads = 0;
  const last = {
    table: 'other',
    get remove() {
      reads += 1;
      if (reads === 4) {
        removal.table = 'other'; // while the last entry's rows are read
      }
      return [];
    },
  };
  await p.batch('main', [removal, last] as Batch);
  assert.deepEqual((await p.get(draft, 'notes', 'monday'))?.data, { title: 'Monday', tags: [] });
});

void test('copy, patch and removeMany refuse a missing table before they read their options', async () => {
  const p = await project(await engine(DB, { worker: false }), 'writes-option-order');
  await assert.rejects(p.copy('main', 'missing-table', 'a', 'b', tooEarly('expect')), notFound);
  await assert.rejects(p.patch('main', 'missing-table', 'a', [], tooEarly('expect')), notFound);
  await assert.rejects(p.removeMany('main', 'missing-table', { ids: ['a'] }, tooEarly('wait')), notFound);
});

void test('put and rename take an expectation only as the options’ own property', async () => {
  const p = await project(await engine(DB, { worker: false }), 'writes-own-expect');
  await p.createTable('main', 'tags', named);
  await p.put('main', 'tags', 'sf', { name: 'SF' });
  await p.put('main', 'tags', 'sf', { name: 'Sci-fi' }, Object.create({ expect: null }));
  await p.rename('main', 'tags', 'sf', 'scifi', Object.create({ expect: 'not-a-version' }));
  assert.deepEqual((await p.get(draft, 'tags', 'scifi'))?.data, { name: 'Sci-fi' });
});

void test('a write counts the rows it wrote before the plugins’ `before` hooks see them', async () => {
  let trimming = false;
  const trimmer = {
    keyword: 'x-trimmer',
    before: async (_ctx: unknown, e: { kind: string; rows?: unknown[] }) => {
      if (trimming && e.kind === 'rows' && e.rows!.length > 1) {
        e.rows!.splice(1);
      }
    },
  } as unknown as Plugin;
  const p = await project(await withPlugins([trimmer]), 'writes-count');
  await p.createTable('main', 'tags', named);
  await p.putMany('main', 'tags', [
    { id: 'sf', data: { name: 'SF' } },
    { id: 'old', data: { name: 'Old' } },
  ]);
  trimming = true;
  const done = await p.patchMany('main', 'tags', { ids: ['sf', 'old'] }, [
    { op: 'replace', path: '/name', value: 'x' },
  ]);
  assert.deepEqual(done.result, { rows: 2 });
});

void test('of two plugins whose read edges fail, the one that rejects first refuses the write', async () => {
  const failing = (keyword: string, reads: () => Promise<never>) => ({ keyword, reads }) as unknown as Plugin;
  const later = failing('x-later', async () => {
    await Promise.resolve();
    throw new EngineError('conflict', 'later');
  });
  const first = failing('x-first', () => Promise.reject(new EngineError('unsupported', 'first')));
  const p = await project(await withPlugins([later, first]), 'writes-reads-order');
  await p.createTable('main', 'tags', named);
  await assert.rejects(p.put('main', 'tags', 'sf', { name: 'SF' }), (e: EngineError) => e.code === 'unsupported');
});
