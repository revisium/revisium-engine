// Query costs: filter + sort on a nested field at an old revision (page of 100) and full-text search at Head.
// Usage: tsx bench/queries.ts [size=100000]. Not counted.
// The seed and each churn commit go in putMany calls of 2,000 (putMany's cap; seed calls were 10,000 before it), so
// `seed (ms)` is not comparable across the cap.
// A big table (above scanLimit versions) is served by declared `x-indexes` only, and a `search` condition in `query` is
// refused there: the indexes are declared in the schema, and the search runs through `search` on the values entry,
// which refuses a word matching more than scanLimit versions (reported as refused). A sorted search is not measured.
import assert from 'node:assert/strict';
import pg from 'pg';
import type { At, Query } from '@revisium/engine';
import { CATALOG } from '../src/engine/versioning/versions/store/fragments.ts';
import { PUT_MAX, SIDE, make, putAll } from './engine.ts';

const size = Number(process.argv[2] ?? 100_000);
const COLORS = ['red', 'green', 'blue', 'black'];
const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma', 'kappa', 'theta'];
const rnd = (n: number) => Math.floor(Math.random() * n);
const id = (i: number) => `r${String(i).padStart(8, '0')}`;
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'specs'],
  properties: {
    name: { type: 'string' },
    specs: {
      type: 'object',
      additionalProperties: false,
      required: ['weight', 'color'],
      properties: { weight: { type: 'number' }, color: { type: 'string' } },
    },
  },
  'x-indexes': [
    {
      fields: [
        ['specs', 'color'],
        ['specs', 'weight'],
      ],
    },
    { fields: [['specs', 'weight']] },
    { kind: 'search' },
  ],
};
// name: one common word (of 8), one of 100 (1 %), one of 1000 (0.1 %).
const data = () => ({
  name: `${WORDS[rnd(8)]} m${rnd(100)} r${rnd(1000)}`,
  specs: { weight: rnd(100_000), color: COLORS[rnd(4)] },
});

async function median(times: number, fn: () => Promise<unknown>): Promise<number> {
  const ms: number[] = [];
  for (let i = 0; i < times; i++) {
    const t = performance.now();
    await fn();
    ms.push(performance.now() - t);
  }
  return Math.round(ms.sort((a, b) => a - b)[Math.floor(times / 2)] * 10) / 10;
}

const v = make();
await v.reset();
await v.createTable('main', 't', SCHEMA);
let t = performance.now();
for (let from = 0; from < size; from += PUT_MAX)
  await v.putMany(
    'main',
    't',
    Array.from({ length: Math.min(PUT_MAX, size - from) }, (_, k) => ({ id: id(from + k), data: data() })),
  );
const old = (await v.commit('main')).rev;
const result: Record<string, number | string> = { 'seed (ms)': Math.round(performance.now() - t) };
// Churn after the old revision: 20 commits of 1 % of the rows each (old versions get `ended`).
for (let c = 0; c < 20; c++) {
  await putAll(
    v,
    'main',
    't',
    [...new Set(Array.from({ length: size / 100 }, () => rnd(size)))].map((i) => ({ id: id(i), data: data() })),
  );
  await v.commit('main');
}
t = performance.now();
await v.ensureIndex('t', ['specs', 'weight']); // the declared entry, ready already: fresh statistics only
result['ensureIndex specs.weight: statistics (ms)'] = Math.round(performance.now() - t);

const oldAt: At = { rev: old };
const head: At = { branch: 'main', at: 'head' };
const redByWeight: Query = {
  where: { data: { path: 'specs.color', equals: 'red' } },
  orderBy: { data: { path: 'specs.weight', direction: 'desc' } },
  take: 100,
};
const first = (await v.query(oldAt, 't', redByWeight)).items;
assert.equal(first.length, 100);
const mid = (
  await v.query(oldAt, 't', {
    ...redByWeight,
    take: 1,
    after: (await v.query(oldAt, 't', { ...redByWeight, take: 1000 })).items.at(-1)!.id,
  })
).items[0];
result['old rev: red, sort weight desc, page 1 (ms)'] = await median(21, () => v.query(oldAt, 't', redByWeight));
result['old rev: same, page 11 (after) (ms)'] = await median(21, () =>
  v.query(oldAt, 't', { ...redByWeight, after: mid.id }),
);
result['Head: same, page 1 (ms)'] = await median(21, () => v.query(head, 't', redByWeight));
const byWeight: Query = {
  where: { data: { path: 'specs.weight', lt: 50_000 } },
  orderBy: redByWeight.orderBy,
  take: 100,
};
result['old rev: weight < 50000, sort weight desc (ms)'] = await median(21, () => v.query(oldAt, 't', byWeight));
result['old rev: weight >= 50000, sort weight desc (ms)'] = await median(21, () =>
  v.query(oldAt, 't', { ...byWeight, where: { data: { path: 'specs.weight', gte: 50_000 } } }),
);
const fts = (text: string) => () => v.search(head, text, { tables: ['t'], limit: 100 });
const refusedOr = (p: Promise<number>) =>
  p.catch((e) => (e.code === 'scan_refused' ? 'scan_refused' : Promise.reject(e)));
result['Head search common word (12.5 %) (ms)'] = await refusedOr(median(21, fts('alpha')));
result['Head search 1 % word (ms)'] = await median(21, fts('m42'));
result['Head search 0.1 % word (ms)'] = await median(21, fts('r421'));
result['Head search two words (0.01 %) (ms)'] = await median(21, fts('m42 r421'));

// Which index each plan uses (same SQL the engine runs, via auto_explain-free EXPLAIN of a captured query).
const c = new pg.Client(SIDE);
await c.connect();
await c.query('set search_path = revisium; set jit = off');
const orig = pg.Client.prototype.query; // reads run in a transaction of their own client
const seen: { text: string; values: unknown[] }[] = [];
(pg.Client.prototype as any).query = function (this: pg.Client, q: any, ...rest: any[]) {
  const text = typeof q === 'string' ? q : q?.text;
  if (text?.includes(' limit ') && !text.includes(`v.tbl::text = '${CATALOG}'`))
    seen.push({ text, values: typeof q === 'string' ? rest[0] : q.values });
  return (orig as any).call(this, q, ...rest);
};
for (const [name, read] of [
  ['old rev', () => v.query(oldAt, 't', redByWeight)],
  ['same field', () => v.query(oldAt, 't', byWeight)],
  ['search 1 %', fts('m42')],
] as const) {
  seen.length = 0;
  await read();
  const plan = (await c.query(`explain ${seen.at(-1)!.text}`, seen.at(-1)!.values)).rows
    .map((r) => r['QUERY PLAN'])
    .join('\n');
  result[`${name} plan index`] =
    [...plan.matchAll(/(?:Index Scan(?: Backward)? using|Bitmap Index Scan on) (\w+)/g)].map((m) => m[1]).join(', ') ||
    'none';
}
pg.Client.prototype.query = orig;
await c.end();

console.log(`\nsize ${size}`);
console.table(result);
await v.close();
