// Schema migration at size: a cast of every row while a reader pages Head and a writer puts into the Draft, the commit,
// an index on the cast field, reads at the old revision, and the revert. Usage: tsx bench/migration.ts [sizes].
// The seed is loaded in putMany calls of 2,000 (putMany's cap; 10,000 before it):
// `seedMs` is not comparable across the cap.
// Not counted.
import assert from 'node:assert/strict';
import { Ajv } from 'ajv';
import type { Engine, Op } from '@revisium/engine';
import { PUT_MAX, make } from './shared.ts';

const sizes = (process.argv[2] ?? '1000000').split(',').map(Number);

const id = (i: number) => `r${String(i).padStart(8, '0')}`;
const rnd = (n: number) => Math.floor(Math.random() * n);
const data = (i: number) => ({ score: rnd(1000), name: `name ${i}`, tags: ['a', 'b'] });
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'name', 'tags'],
  properties: {
    score: { type: 'number' },
    name: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
  },
  'x-indexes': [{ fields: [['score']] }], // the find on the cast field: a big table needs a declared index; it follows the cast
};
const FORWARD: Op[] = [
  { op: 'add', table: 't', path: ['active'], schema: { type: 'boolean' }, default: true },
  { op: 'cast', table: 't', path: ['score'], to: 'string' },
  { op: 'move', table: 't', path: ['name'], to: ['meta', 'name'] },
];
const newShape = (i: number) => ({
  score: String(rnd(1000)),
  meta: { name: `name ${i}` },
  tags: ['a', 'b'],
  active: true,
});
const BACKWARD: Op[] = [
  { op: 'remove', table: 't', path: ['active'] },
  { op: 'cast', table: 't', path: ['score'], to: 'number' },
  { op: 'move', table: 't', path: ['meta', 'name'], to: ['name'] },
];

const ms = (t: number) => Math.round((performance.now() - t) * 10) / 10;
const sec = (t: number) => Math.round(performance.now() - t) / 1000;
const mid = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;

async function median(times: number, fn: () => Promise<unknown>): Promise<number> {
  const xs: number[] = [];
  for (let i = 0; i < times; i++) {
    const t = performance.now();
    await fn();
    xs.push(ms(t));
  }
  return mid(xs);
}

// Runs `work` while a reader pages main Head in a loop and, if given, a writer puts rows in the
// new shape into the main Draft; returns work seconds, read and put latencies, refused puts.
async function underLoad(reader: Engine, size: number, work: () => Promise<unknown>, writer?: Engine) {
  const reads: number[] = [];
  const puts: number[] = [];
  let refused = 0;
  let done = false;
  const readLoop = (async () => {
    while (!done) {
      const t = performance.now();
      const page = (await reader.list({ branch: 'main', at: 'head' }, 't', { after: id(rnd(size - 100)), limit: 100 }))
        .items;
      reads.push(ms(t));
      assert.equal(page.length, 100);
    }
  })();
  const writeLoop = (async () => {
    for (let k = 0; writer && !done; k++) {
      const n = k % 2 ? rnd(size) : size + k; // alternately an existing row and a new one
      const t = performance.now();
      await writer.put('main', 't', id(n), newShape(n)).then(
        () => puts.push(ms(t)),
        () => refused++,
      );
    }
  })();
  const t = performance.now();
  await work().finally(() => (done = true));
  const seconds = sec(t);
  await Promise.all([readLoop, writeLoop]);
  return { seconds, reads, puts, refused };
}

// Rows of the Draft that do not validate against the Draft schema, paged by id.
async function invalidRows(v: Engine): Promise<number> {
  const at = { branch: 'main', at: 'draft' } as const;
  const check = new Ajv({ strict: false }).compile((await v.schema(at, 't')).schema); // the stored document carries x-id, x-order, x-indexes
  let invalid = 0;
  for (let after = ''; ;) {
    const page = (await v.list(at, 't', { after, limit: 10_000 })).items;
    if (page.length === 0) return invalid;
    invalid += page.filter((r) => !check(r.data)).length;
    after = page[page.length - 1].id;
  }
}

for (const size of sizes) {
  const v = make();
  await v.reset();
  await v.createTable('main', 't', SCHEMA);
  let t = performance.now();
  for (let from = 0; from < size; from += PUT_MAX) {
    const rows = Array.from({ length: Math.min(PUT_MAX, size - from) }, (_, k) => ({
      id: id(from + k),
      data: data(from + k),
    }));
    await v.putMany('main', 't', rows);
  }
  await v.ensureIndex('t', ['score']); // as in bench/versioning.ts: also refreshes planner statistics
  const oldRev = (await v.commit('main')).rev;
  const result: Record<string, number> = { seedMs: Math.round(performance.now() - t) };
  const reader = make();
  result['main Head page of 100, idle (ms)'] = await median(20, () =>
    reader.list({ branch: 'main', at: 'head' }, 't', { after: id(rnd(size - 100)), limit: 100 }),
  );

  const writer = make();
  const forward = await underLoad(reader, size, () => v.migrate('main', FORWARD), writer);
  result['migrate (s)'] = forward.seconds;
  result['Head page of 100 during migrate, median (ms)'] = mid(forward.reads);
  result['Head page of 100 during migrate, max (ms)'] = Math.max(...forward.reads);
  result['Head reads during migrate'] = forward.reads.length;
  result['Draft put during migrate, median (ms)'] = mid(forward.puts);
  result['Draft put during migrate, max (ms)'] = Math.max(...forward.puts, 0);
  result['Draft puts succeeded'] = forward.puts.length;
  result['Draft puts refused'] = forward.refused;
  const last = await v.get({ branch: 'main', at: 'draft' }, 't', id(size - 1));
  assert.deepEqual(
    [(last?.data as any)?.meta?.name, typeof (last?.data as any)?.score],
    [`name ${size - 1}`, 'string'],
  );
  result['Draft rows invalid against new schema (must be 0)'] = await invalidRows(v);

  t = performance.now();
  await v.commit('main');
  result['commit after migrate (ms)'] = ms(t);
  t = performance.now();
  await v.ensureIndex('t', ['score']);
  result['ensureIndex on the cast field (ms)'] = ms(t);
  const head = { branch: 'main', at: 'head' } as const;
  const top = (
    await v.query(head, 't', {
      where: { data: { path: 'score', gt: '900' } },
      orderBy: { data: { path: 'score', direction: 'desc' } },
      take: 100,
    })
  ).items;
  assert.ok(
    top.length === 100 && top.every((r) => typeof (r.data as any).score === 'string' && (r.data as any).score > '900'),
  );
  result['find page of 100 on the cast field at Head (ms)'] = await median(5, () =>
    v.query(head, 't', {
      where: { data: { path: 'score', gt: '900' } },
      orderBy: { data: { path: 'score', direction: 'desc' } },
      take: 100,
    }),
  );
  result['page of 100 at pre-migration revision (ms)'] = await median(10, () =>
    v.list({ rev: oldRev }, 't', { after: id(rnd(size - 100)), limit: 100 }),
  );
  const old = await v.get({ rev: oldRev }, 't', id(0));
  assert.deepEqual(old?.data && Object.keys(old.data as object).sort(), ['name', 'score', 'tags']);

  // A fresh migration of every row (the reverse ops), then its revert.
  const backward = await underLoad(reader, size, () => v.migrate('main', BACKWARD));
  result['second migrate (s)'] = backward.seconds;
  const revert = await underLoad(reader, size, () => v.revert('main'));
  result['revert of the migration (s)'] = revert.seconds;
  result['Head page of 100 during revert, max (ms)'] = Math.max(...revert.reads, 0);
  const after = await v.get({ branch: 'main', at: 'draft' }, 't', id(0));
  assert.equal((after?.data as any)?.meta?.name, 'name 0', 'revert returns the Draft to Head');

  console.log(`\nsize ${size}`);
  console.table(result);
  await reader.close();
  await writer.close();
  await v.close();
}
