// Versioning costs at size: seed, commit, a page at an old revision, fork, diff, filter + sort at an old revision.
// Usage: tsx bench/versioning.ts [sizes]. Not counted.
// The seed is loaded in putMany calls of 2,000 (putMany's cap; 10,000 before it):
// `seedMs` is not comparable across the cap.
import type { Engine } from '@revisium/engine';
import { PUT_MAX, make, others } from './shared.ts';

const sizes = (process.argv[2] ?? '10000,1000000').split(',').map(Number);
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'name', 'tags'],
  properties: {
    score: { type: 'number' },
    name: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
  },
  'x-indexes': [{ fields: [['score']] }], // the filter + sort: a big table is served by a declared index only
};

const id = (i: number) => `r${String(i).padStart(8, '0')}`;
const rnd = (n: number) => Math.floor(Math.random() * n);
const data = (i: number) => ({ score: rnd(1000), name: `name ${i}`, tags: ['a', 'b'] });

async function median(times: number, fn: () => Promise<unknown>): Promise<number> {
  const ms: number[] = [];
  for (let i = 0; i < times; i++) {
    const t = performance.now();
    await fn();
    ms.push(performance.now() - t);
  }
  ms.sort((a, b) => a - b);
  return Math.round(ms[Math.floor(ms.length / 2)] * 10) / 10;
}

async function changeRows(v: Engine, size: number, count: number) {
  for (let i = 0; i < count; i++) {
    const n = rnd(size);
    await v.put('main', 't', id(n), data(n));
  }
}

for (const size of sizes) {
  const v = make();
  await v.reset();
  await others(v);
  await v.createTable('main', 't', SCHEMA);
  let t = performance.now();
  for (let from = 0; from < size; from += PUT_MAX) {
    const rows = Array.from({ length: Math.min(PUT_MAX, size - from) }, (_, k) => ({
      id: id(from + k),
      data: data(from + k),
    }));
    await v.putMany('main', 't', rows);
  }
  await v.ensureIndex('t', ['score']);
  const oldRev = (await v.commit('main')).rev;
  const seedMs = Math.round(performance.now() - t);
  for (let c = 0; c < 20; c++) {
    await changeRows(v, size, 100);
    await v.commit('main');
  }

  const result: Record<string, number> = { seedMs };
  const commitMs: number[] = [];
  for (let i = 0; i < 5; i++) {
    await changeRows(v, size, 10);
    t = performance.now();
    await v.commit('main');
    commitMs.push(performance.now() - t);
  }
  result['commit of 10 changes'] = Math.round(commitMs.sort((x, y) => x - y)[2] * 10) / 10;
  result['page of 100 at old revision'] = await median(10, () =>
    v.list({ rev: oldRev }, 't', { after: id(rnd(size)), limit: 100 }),
  );
  let forks = 0;
  result['fork'] = await median(5, () => v.fork(`b${forks++}`, { branch: 'main', at: 'head' }));
  await changeRows(v, size, 10);
  const a = (await v.commit('main')).rev;
  await changeRows(v, size, 10);
  const b = (await v.commit('main')).rev;
  result['diff of 10 changes'] = await median(5, () => v.diff({ rev: a }, { rev: b }));
  result['filter+sort page at old revision'] = await median(10, () =>
    v.query({ rev: oldRev }, 't', {
      where: { data: { path: 'score', gt: 900 } },
      orderBy: { data: { path: 'score', direction: 'desc' } },
      take: 100,
    }),
  );
  console.log(`\nsize ${size}`);
  console.table(result);
  await v.close();
}
