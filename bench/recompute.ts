// Recompute cost by dependants. N products over N/1000 categories (1,000 products each),
// product.final = price * (1 - category.discount), category.n/sum = backlink aggregates over products.
// Measures put of one category (1,000 dependants recomputed in the same Draft), put of one product
// (its category's aggregates recomputed over 1,000 referrers), and a plain put for reference; median of RUNS.
// More than 500 dependants are recomputed by a derive job: the category put returns first, `category fresh`
// is the time until its jobs are done (the dependants are read after it).
// Usage: tsx bench/recompute.ts [N=100000]. Not counted.
// Products are seeded in putMany calls of 2,000 (putMany's cap; 10,000 before it):
// the seed time is not comparable across the cap.
import assert from 'node:assert/strict';
import pg from 'pg';
import { PUT_MAX, SIDE, make } from './shared.ts';

const N = Number(process.argv[2] ?? 100000);
const PER = 1000,
  RUNS = 7,
  CHUNK = PUT_MAX;
const num = { type: 'number' };
const obj = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const f = (expression: string) => ({ $ref: 'builtin:Formula', 'x-with': { result: { type: 'number' }, expression } });
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const pad = (i: number) => String(i).padStart(6, '0');
const draft = { branch: 'main', at: 'draft' } as const;

// Fresh statistics (as ensureIndex does): without them the keep_ended trigger plans a scan per written row. Tried again
// when it deadlocks with a job of the worker (an index build waiting for it).
async function analyze() {
  const c = new pg.Client(SIDE);
  await c.connect();
  for (let i = 0; ; i++)
    try {
      await c.query('analyze revisium.ver');
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== '40P01' || i === 4) throw e;
    }
  await c.end();
}

const v = make();
try {
  await v.reset();
  await v.createTable('main', 'categories', obj({ discount: num }));
  await v.createTable(
    'main',
    'products',
    obj({
      price: num,
      category: { $ref: 'builtin:Link', 'x-with': { to: 'categories' } },
      final: f('price * (1 - category.discount)'),
    }),
  );
  await v.createTable('main', 'plain', obj({ price: num }));
  await v.commit('main');
  const cats = N / PER;
  await v.putMany(
    'main',
    'categories',
    Array.from({ length: cats }, (_, i) => ({ id: `c${pad(i)}`, data: { discount: 0.5 } })),
  );
  let t0 = performance.now();
  for (let s = 0; s < N; s += CHUNK, s === CHUNK && (await analyze()))
    await v.putMany(
      'main',
      'products',
      Array.from({ length: Math.min(CHUNK, N - s) }, (_, k) => ({
        id: `p${pad(s + k)}`,
        data: { price: 10, category: `c${pad((s + k) % cats)}`, final: 0 },
      })),
    );
  console.log(`seed ${N} products over ${cats} categories: ${(performance.now() - t0).toFixed(0)} ms`);
  await v.putMany('main', 'plain', [{ id: 'x', data: { price: 1 } }]);
  await v.commit('main');
  await analyze();
  await v.migrate('main', [
    { op: 'add', table: 'categories', path: ['n'], schema: f('count(@referrers(products.category)[*])'), default: 0 },
    {
      op: 'add',
      table: 'categories',
      path: ['sum'],
      schema: f('sum(@referrers(products.category)[*].final)'),
      default: 0,
    },
  ]);
  await v.commit('main');

  const times: Record<string, number[]> = { category: [], 'category fresh': [], product: [], plain: [] };
  const settled = async () => {
    for (const j of (await v.jobs('main')).items) await v.waitJob(j.job);
  };
  for (let run = 0; run < RUNS; run++) {
    const c = `c${pad(run)}`,
      discount = 0.25; // each run a fresh category: all 1,000 dependants change
    t0 = performance.now();
    await v.put('main', 'categories', c, { discount, n: 0, sum: 0 });
    times.category.push(performance.now() - t0);
    await settled();
    times['category fresh'].push(performance.now() - t0);
    t0 = performance.now();
    await v.put('main', 'products', `p${pad(run)}`, { price: 20, category: c, final: 0 });
    times.product.push(performance.now() - t0);
    await settled();
    t0 = performance.now();
    await v.put('main', 'plain', 'x', { price: run });
    times.plain.push(performance.now() - t0);
    const sample = (
      await v.query(draft, 'products', { where: { data: { path: 'category', equals: c } }, take: PER })
    ).items.filter((r) => (r.data as any).price === 10);
    assert.ok(
      sample.every((r) => (r.data as any).final === 10 * (1 - discount)),
      'dependants recomputed',
    );
    const cat = (await v.get(draft, 'categories', c))!.data as any;
    assert.equal(cat.n, PER);
    assert.equal(cat.sum, (PER - 1) * 10 * (1 - discount) + 20 * (1 - discount));
  }
  for (const [k, xs] of Object.entries(times))
    console.log(
      `put ${k} at ${N} rows, median of ${RUNS}: ${median(xs).toFixed(1)} ms (${xs.map((x) => x.toFixed(0)).join(' / ')})`,
    );
} finally {
  await v.close();
}
