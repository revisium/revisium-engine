// History reads: a table of N rows; one row gets 1,000 versions (1,000 commits, each also changing 100 other
// rows), half of them on a fork. Timed: pages of 50 of that row's history (first, deep, from an old revision,
// with changedFields), the table history with row counts, revisions. Usage: tsx bench/history.ts [N]
// The seed is loaded in putMany calls of 2,000 (putMany's cap; 10,000 before it):
// its time is not comparable across the cap.
import { PUT_MAX, endedMismatches, make } from './engine.ts';

const size = Number(process.argv[2] ?? 100_000);
const VERSIONS = 1000;
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'name', 'meta'],
  properties: {
    score: { type: 'number' },
    name: { type: 'string' },
    meta: { type: 'object', additionalProperties: false, required: ['n'], properties: { n: { type: 'number' } } },
  },
};
const id = (i: number) => `r${String(i).padStart(8, '0')}`;
const row = (i: number, k: number) => ({ score: i % 1000, name: `n${i}.${k}`, meta: { n: k } });
const ms = (t: number) => Math.round((performance.now() - t) * 100) / 100;

const v = make();
async function time(name: string, fn: () => Promise<{ items: unknown[] }>) {
  const xs: number[] = [];
  let n = 0;
  for (let i = 0; i < 21; i++) {
    const t = performance.now();
    n = (await fn()).items.length;
    xs.push(ms(t));
  }
  xs.sort((a, b) => a - b);
  console.log(`${name}: median ${xs[10]} ms, p90 ${xs[18]} ms (${n} entries)`);
}

try {
  await v.reset();
  await v.createTable('main', 't', SCHEMA);
  let t = performance.now();
  for (let from = 0; from < size; from += PUT_MAX)
    await v.putMany(
      'main',
      't',
      Array.from({ length: Math.min(PUT_MAX, size - from) }, (_, k) => ({ id: id(from + k), data: row(from + k, 0) })),
    );
  await v.commit('main');
  console.log(`seed ${size}: ${ms(t)} ms`);
  t = performance.now();
  const hot = id(Math.floor(size / 2));
  let mid = '';
  for (let k = 1; k < VERSIONS; k++) {
    const branch = k <= VERSIONS / 2 ? 'main' : 'feat';
    if (k === VERSIONS / 2 + 1) await v.fork('feat', { branch: 'main', at: 'head' });
    const others = Array.from({ length: 100 }, (_, j) => ((k * 100 + j) * 7919) % size).filter((i) => id(i) !== hot);
    await v.putMany(branch, 't', [
      { id: hot, data: row(0, k) },
      ...others.map((i) => ({ id: id(i), data: row(i, k) })),
    ]);
    const rev = (await v.commit(branch)).rev;
    if (k === VERSIONS / 2) mid = rev;
  }
  await v.put('feat', 't', hot, row(0, VERSIONS)); // the Draft version: 1,000 in all
  console.log(`${VERSIONS} versions of one row (+100 rows per commit): ${ms(t)} ms`);
  await v.close();

  const w = make();
  const draft = { branch: 'feat', at: 'draft' as const };
  const all = (await w.history(draft, 't', { id: hot, limit: 2000 })).items;
  console.log(`row history length: ${all.length} (${all.filter((e) => e.branch === 'main').length} labelled main)`);
  await time('row history, first page of 50 (Draft)', () => w.history(draft, 't', { id: hot, limit: 50 }));
  await time('row history, first page of 50 with changedFields', () =>
    w.history(draft, 't', { id: hot, limit: 50, fields: true }),
  );
  await time('row history, page of 50 after 900 entries', () =>
    w.history(draft, 't', { id: hot, limit: 50, after: all[899].rev! }),
  );
  await time('row history, page of 50 at an old revision (main, 500th)', () =>
    w.history({ rev: mid }, 't', { id: hot, limit: 50 }),
  );
  await time('table history (own changes)', () => w.history(draft, 't'));
  await time('table history with row counts, page of 50', () => w.history(draft, 't', { rowCounts: true, limit: 50 }));
  await time('revisions of feat, page of 50', () => w.revisions('feat', { limit: 50 }));
  await w.close();
  const [bad, total] = await endedMismatches();
  console.log(`ended invariant: ${bad} mismatches of ${total} versions`);
} finally {
  await v.close().catch(() => {});
}
