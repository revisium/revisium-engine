// Merge cost: a table of N rows on main; a fork changes K rows (K = 1,000 and 10, also 100 changed on
// both sides, other fields) and commits; merge into main's Draft, timed, then reverted. Usage: tsx bench/merge.ts [N]
// The seed is loaded in putMany calls of 2,000 (putMany's cap; 10,000 before it):
// its time is not comparable across the cap.
import { PUT_MAX, endedMismatches, make } from './shared.ts';

const size = Number(process.argv[2] ?? 1_000_000);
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
      Array.from({ length: Math.min(PUT_MAX, size - from) }, (_, k) => ({
        id: id(from + k),
        data: { score: (from + k) % 1000, name: `n${from + k}`, tags: ['a'] },
      })),
    );
  await v.commit('main');
  console.log(`seed ${size}: ${ms(t)} ms`);

  let fork = 0;
  const run = async (k: number, both = 0) => {
    const name = `f${++fork}`,
      step = Math.floor(size / k),
      nums = Array.from({ length: k }, (_, i) => i * step + fork),
      ids = nums.map(id);
    await v.fork(name, { branch: 'main', at: 'head' });
    await v.putMany(
      name,
      't',
      ids.map((x, i) => ({ id: x, data: { score: -fork, name: `f${fork}.${i}`, tags: ['a'] } })),
    );
    await v.commit(name);
    if (both)
      await v.putMany(
        'main',
        't',
        nums.slice(0, both).map((n) => ({ id: id(n), data: { score: n % 1000, name: `n${n}`, tags: ['m'] } })),
      );
    t = performance.now();
    await v.merge('main', { branch: name, at: 'head' });
    const took = ms(t);
    await v.revert('main');
    return took;
  };
  for (const [k, both] of [
    [1000, 0],
    [1000, 100],
    [10, 0],
  ]) {
    const xs: number[] = [];
    for (let i = 0; i < 5; i++) xs.push(await run(k, both));
    console.log(
      `merge of ${k} changed rows${both ? ` (${both} also changed on main, other fields)` : ''} into ${size}: median ${median(xs)} ms, all ${xs.join(' / ')}`,
    );
  }
  const [bad, total] = await endedMismatches();
  console.log(`ended invariant: ${bad} mismatches of ${total} versions`);
} finally {
  await v.close();
}
