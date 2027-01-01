// Put-heavy write cost with links + formulas and several tables in the catalog.
// 20 filler tables, customers (formula), orders (link + formulas, forward read through the link). Measures
// putMany of N orders, and S single puts (median ms per put). Usage: tsx bench/puts.ts [N=10000] [S=300]. Not counted.
// "putMany N orders" is the total of N orders sent in calls of 2,000 (putMany's cap) one after another; it was one
// call of N orders before the cap.
import { make, others, putAll } from './shared.ts';

const N = Number(process.argv[2] ?? 10000),
  S = Number(process.argv[3] ?? 300);
const num = { type: 'number' },
  str = { type: 'string' };
const obj = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const f = (expression: string, type = 'number') => ({
  $ref: 'builtin:Formula',
  'x-with': { result: { type }, expression },
});
const v = make();
try {
  await v.reset();
  await others(v);
  for (let i = 0; i < 20; i++)
    await v.createTable('main', `filler${i}`, obj({ a: str, b: num, c: obj({ d: str, e: num }) }));
  await v.createTable('main', 'customers', obj({ name: str, discount: num, rate: f('discount / 100') }));
  await v.createTable(
    'main',
    'orders',
    obj({
      customer: { $ref: 'builtin:Link', 'x-with': { to: 'customers' } },
      price: num,
      qty: num,
      total: f('price * qty'),
      net: f('total * (1 - customer.rate)'),
    }),
  );
  await v.putMany(
    'main',
    'customers',
    Array.from({ length: 100 }, (_, i) => ({ id: `c${i}`, data: { name: `c${i}`, discount: i % 30, rate: 0 } })),
  );
  await v.commit('main');
  const rows = Array.from({ length: N }, (_, i) => ({
    id: `o${String(i).padStart(6, '0')}`,
    data: { customer: `c${i % 100}`, price: i % 50, qty: (i % 7) + 1, total: 0, net: 0 },
  }));
  let t = performance.now();
  await putAll(v, 'main', 'orders', rows);
  const many = performance.now() - t;
  const ms: number[] = [];
  for (let i = 0; i < S; i++) {
    t = performance.now();
    await v.put('main', 'orders', `s${i}`, { customer: `c${i % 100}`, price: i, qty: 2, total: 0, net: 0 });
    ms.push(performance.now() - t);
  }
  ms.sort((a, b) => a - b);
  console.log(
    `putMany ${N} orders: ${many.toFixed(0)} ms; single put median ${ms[ms.length >> 1].toFixed(2)} ms, p90 ${ms[Math.floor(ms.length * 0.9)].toFixed(2)} ms (${S} puts)`,
  );
} finally {
  await v.close();
}
