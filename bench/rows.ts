// Row API numbers (recorded, no limits): patch vs put with expect (median of S), patchMany 500 at once vs 501 by
// job, 8 concurrent patchers of one branch vs one, count of N matches by an index, copy. Usage: tsx bench/rows.ts [N=10000]
import { PUT_MAX, make } from './engine.ts';

const N = Number(process.argv[2] ?? 10000);
const v = make();
const num = { type: 'number' },
  str = { type: 'string' },
  draft = { branch: 'main', at: 'draft' } as const;
const obj = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const f = (expression: string) => ({ $ref: 'builtin:Formula', 'x-with': { result: { type: 'number' }, expression } });
const time = async (fn: () => Promise<unknown>) => {
  const t = performance.now();
  await fn();
  return performance.now() - t;
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const out: Record<string, string> = {};
const id = (i: number) => `o${String(i).padStart(6, '0')}`;

async function setup(rows: number) {
  await v.reset();
  await v.createTable('main', 'customers', obj({ name: str, rate: num }));
  await v.createTable('main', 'orders', {
    ...obj({
      customer: { $ref: 'builtin:Link', 'x-with': { to: 'customers' } },
      status: str,
      price: num,
      qty: num,
      tags: { type: 'array', items: str },
      total: f('price * qty'),
      net: f('total * (1 - customer.rate)'),
    }),
    'x-indexes': [{ fields: [['status']] }],
  });
  await v.putMany(
    'main',
    'customers',
    Array.from({ length: 100 }, (_, i) => ({ id: `c${i}`, data: { name: `c${i}`, rate: (i % 30) / 100 } })),
  );
  for (let i = 0; i < rows; i += PUT_MAX)
    await v.putMany(
      'main',
      'orders',
      Array.from({ length: Math.min(PUT_MAX, rows - i) }, (_, k) => ({
        id: id(i + k),
        data: {
          customer: `c${(i + k) % 100}`,
          status: (i + k) % 2 ? 'new' : 'old',
          price: (i + k) % 50,
          qty: 2,
          tags: [],
          total: 0,
          net: 0,
        },
      })),
    );
  await v.commit('main');
}

try {
  await setup(N);
  const S = 200,
    put: number[] = [],
    patch: number[] = [];
  for (let i = 0; i < S; i++) {
    // interleaved, one row each, both with an expected version
    const a = await v.get(draft, 'orders', id(i)),
      b = await v.get(draft, 'orders', id(i + S));
    put.push(await time(() => v.put('main', 'orders', id(i), { ...(a!.data as any), qty: 3 }, { expect: a!.version })));
    patch.push(
      await time(() =>
        v.patch('main', 'orders', id(i + S), [{ op: 'replace', path: '/qty', value: 3 }], { expect: b!.version }),
      ),
    );
  }
  out.single = `put+expect median ${median(put).toFixed(2)} ms, patch+expect median ${median(patch).toFixed(2)} ms, ratio ${(median(patch) / median(put)).toFixed(2)}`;
  const ids = (k: number, from: number) => Array.from({ length: k }, (_, i) => id(from + i));
  const at500 = await time(() =>
    v.patchMany('main', 'orders', { ids: ids(500, 1000) }, [{ op: 'add', path: '/tags/-', value: 'sale' }]),
  );
  const at501 = await time(() =>
    v.patchMany('main', 'orders', { ids: ids(501, 2000) }, [{ op: 'add', path: '/tags/-', value: 'sale' }]),
  );
  out.many = `patchMany 500 at once ${at500.toFixed(0)} ms, 501 by job ${at501.toFixed(0)} ms (${(at501 / at500).toFixed(2)}x)`;
  const P = 8,
    K = 25,
    one = await time(async () => {
      for (let i = 0; i < P * K; i++)
        await v.patch('main', 'orders', id(3000 + i), [{ op: 'replace', path: '/price', value: 1 }]);
    });
  const eight = await time(() =>
    Promise.all(
      Array.from({ length: P }, async (_, w) => {
        for (let i = 0; i < K; i++)
          await v.patch('main', 'orders', id(4000 + w * K + i), [{ op: 'replace', path: '/price', value: 1 }]);
      }),
    ),
  );
  out.concurrent = `${P * K} patches: one writer ${one.toFixed(0)} ms, ${P} writers ${eight.toFixed(0)} ms (${(one / eight).toFixed(2)}x throughput)`;
  const c = await time(() => v.count(draft, 'orders', { where: { data: { path: 'status', equals: 'new' } } }));
  out.count = `count of ${N / 2} matches by index: ${c.toFixed(0)} ms (scanLimit default; table ${N} rows)`;
  const copies: number[] = [];
  for (let i = 0; i < 20; i++) copies.push(await time(() => v.copy('main', 'orders', id(i), `copy${i}`)));
  out.copy = `copy median ${median(copies).toFixed(2)} ms`;

  console.log(JSON.stringify({ N, ...out }));
} finally {
  await v.close();
}
