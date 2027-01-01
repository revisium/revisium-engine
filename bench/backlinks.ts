// Link costs at size: backlinks of a hot target (1,000 referrers) at an old revision after churn, removes, a refused
// remove and a rename of the hot target. Usage: tsx bench/backlinks.ts [size]. Not counted.
// The seed is loaded in putMany calls of 2,000 (putMany's cap; 10,000 before it):
// `seedMs` is not comparable across the cap.
import { EngineError, type Backlink, type Engine } from '@revisium/engine';
import { PUT_MAX, make } from './shared.ts';

const size = Number(process.argv[2] ?? 1_000_000);
const link = { $ref: 'builtin:Link', 'x-with': { to: 't' } };

const HOT = 'hot';
const HOT_REFS = 1000;
const id = (i: number) => `r${String(i).padStart(8, '0')}`;
const rnd = (n: number) => Math.floor(Math.random() * n);
// Referrers 0..999 link to the hot target (even ones via `ref`, odd ones via `tags[]`; swapped
// flips that); every other link goes to a random target in the lower half, so targets in the
// upper half are never referenced.
const half = Math.floor(size / 2);
const other = () => id(rnd(half));
function referrer(i: number, n: number, swapped = false): { id: string; data: unknown } {
  if (i >= HOT_REFS) return { id: id(i), data: { ref: other(), tags: [], n } };
  const viaRef = (i % 2 === 0) !== swapped;
  return { id: id(i), data: viaRef ? { ref: HOT, tags: [other()], n } : { ref: other(), tags: [other(), HOT], n } };
}

async function median(times: number, fn: (i: number) => Promise<unknown>): Promise<number> {
  const ms: number[] = [];
  for (let i = 0; i < times; i++) {
    const t = performance.now();
    await fn(i);
    ms.push(performance.now() - t);
  }
  ms.sort((a, b) => a - b);
  return Math.round(ms[Math.floor(ms.length / 2)] * 10) / 10;
}

async function load(v: Engine, table: string, row: (i: number) => { id: string; data: unknown }) {
  for (let from = 0; from < size; from += PUT_MAX) {
    await v.putMany(
      'main',
      table,
      Array.from({ length: Math.min(PUT_MAX, size - from) }, (_, k) => row(from + k)),
    );
  }
}

const v = make();
await v.reset();
await v.createTable('main', 't', { type: 'object', properties: { n: { type: 'number' } } });
await v.createTable('main', 'r', {
  type: 'object',
  properties: { ref: link, tags: { type: 'array', items: link }, n: { type: 'number' } },
});
const t = performance.now();
await v.put('main', 't', HOT, { n: -1 });
await load(v, 't', (i) => ({ id: id(i), data: { n: i } }));
await load(v, 'r', (i) => referrer(i, i));
const oldRev = (await v.commit('main')).rev;
const result: Record<string, number> = { seedMs: Math.round(performance.now() - t) };
// 20 commits x 100 changes: 20 hot referrers switch field (still 1,000 referrers), 40 other
// referrers get new links, 40 targets get new data.
for (let c = 0; c < 20; c++) {
  const hot = Array.from({ length: 20 }, () => referrer(rnd(HOT_REFS), -c, c % 2 === 0));
  const rest = Array.from({ length: 40 }, () => referrer(HOT_REFS + rnd(size - HOT_REFS), -c));
  for (const row of [...hot, ...rest]) await v.put('main', 'r', row.id, row.data);
  for (let k = 0; k < 40; k++) await v.put('main', 't', id(rnd(size)), { n: rnd(1000) });
  await v.commit('main');
}

result['page of 100 backlinks at old revision after churn'] = await median(10, async () => {
  const after: Backlink = { table: 'r', id: id(rnd(HOT_REFS - 100)), path: ['ref'] };
  const page = (await v.backlinks({ rev: oldRev }, 't', HOT, { after: JSON.stringify(after), limit: 100 })).items; // the cursor of that entry
  if (page.length !== 100) throw new Error(`expected a page of 100 backlinks, got ${page.length}`);
});
result['remove of an unreferenced row'] = await median(10, (i) => v.remove('main', 't', id(half + i)));
result['refused remove of the hot target'] = await median(10, async () => {
  const refused = await v.remove('main', 't', HOT).then(
    () => false,
    (e) => e instanceof EngineError,
  );
  if (!refused) throw new Error('remove of the hot target was not refused');
});
result['rename of the hot target (1,000 referrers)'] = await median(3, (i) =>
  v.rename('main', 't', i % 2 ? `${HOT}2` : HOT, i % 2 ? HOT : `${HOT}2`),
);
await v.revert('main'); // an index rebuild is not measured: not in the public API (indexes are the only derived data)
console.log(`\nsize ${size}`);
console.table(result);
await v.close();
