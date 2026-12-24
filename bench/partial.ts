// Partial commit and revert cost: a table of N rows, a Draft of 1,000 changed rows; partial commit of 10 rows, of 10
// fields, partial revert of 10 rows (each topped up to 1,000 again). Usage: tsx bench/partial.ts [N]
// The seed is loaded in putMany calls of 2,000 (putMany's cap; 10,000 before it):
// its time is not comparable across the cap.
import type { Select } from '@revisium/engine';
import { PUT_MAX, endedMismatches, make } from './engine.ts';

const size = Number(process.argv[2] ?? 1_000_000);
const DRAFT = 1000;
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'name', 'tags'],
  properties: {
    score: { type: 'number' },
    name: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
  },
};
const id = (i: number) => `r${String(i).padStart(8, '0')}`;
const data = (i: number, k = 0) => ({ score: i % 1000, name: `name ${i}.${k}`, tags: ['a', 'b'] });
const ms = (t: number) => Math.round((performance.now() - t) * 10) / 10;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const v = make();
try {
  await v.reset();
  await v.createTable('main', 't', SCHEMA);
  let t = performance.now();
  for (let from = 0; from < size; from += PUT_MAX)
    await v.putMany(
      'main',
      't',
      Array.from({ length: Math.min(PUT_MAX, size - from) }, (_, k) => ({ id: id(from + k), data: data(from + k) })),
    );
  await v.commit('main');
  console.log(`seed ${size}: ${ms(t)} ms`);

  // The Draft: rows 0, step, 2*step, ... changed; `pool` = changed ids not yet published.
  const step = Math.floor(size / (DRAFT * 10));
  let next = 0,
    round = 0;
  const pool: string[] = [];
  const topUp = async (n: number) => {
    const rows = Array.from({ length: n }, () => ({ id: id(next * step), data: data(next++ * step, ++round) }));
    await v.putMany('main', 't', rows);
    pool.push(...rows.map((r) => r.id));
  };
  await topUp(DRAFT);

  const out: Record<string, number[]> = { rows: [], fields: [], revert: [] };
  const run = async (name: string, fn: (s: Select[]) => Promise<unknown>, sel: (id: string) => Select) => {
    for (let i = 0; i < 7; i++) {
      const ids = pool.splice(0, 10);
      t = performance.now();
      await fn(ids.map(sel));
      out[name].push(ms(t));
      await topUp(10);
    }
  };
  await run(
    'rows',
    (s) => v.commit('main', { select: s }),
    (x) => ({ table: 't', id: x }),
  );
  await run(
    'fields',
    (s) => v.commit('main', { select: s }),
    (x) => ({ table: 't', id: x, path: ['name'] }),
  );
  await run(
    'revert',
    (s) => v.revert('main', { select: s }),
    (x) => ({ table: 't', id: x }),
  );
  t = performance.now();
  const n = (await v.diff({ branch: 'main', at: 'head' }, { branch: 'main', at: 'draft' })).length;
  console.log(`diff Head->Draft after: ${n} changes, ${ms(t)} ms`);
  for (const [k, xs] of Object.entries(out))
    console.log(`partial ${k} of 10 (Draft ~${DRAFT}): median ${median(xs)} ms, all ${xs.join(' / ')}`);
  const [bad, total] = await endedMismatches();
  console.log(`ended invariant: ${bad} mismatches of ${total} versions`);
} finally {
  await v.close();
}
