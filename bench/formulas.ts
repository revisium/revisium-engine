// Write cost of formula fields. putMany of N new rows into a fresh table with 3 formula
// fields vs a fresh table with 3 plain fields (same values sent), alternating order, median of RUNS. Also a
// migration adding one field to N rows: formula (rows recomputed in TS, batched) vs plain.
// "putMany N rows" is the total of N rows sent in calls of 2,000 (putMany's cap) one after another; it was one call
// of N rows before the cap.
// Usage: tsx bench/formulas.ts [N=10000]. Not counted.
import { make, putAll } from './shared.ts';

const N = Number(process.argv[2] ?? 10000);
const RUNS = 7;
const num = { type: 'number' };
const str = { type: 'string' };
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
const base = { name: str, price: num, qty: num, discount: num };
const plain = obj({ ...base, total: num, net: num, big: { type: 'boolean' } });
const formula = obj({ ...base, total: f('price * qty'), net: f('total - discount'), big: f('net > 1000', 'boolean') });
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const v = make();
try {
  await v.reset();
  const times: Record<string, number[]> = { plain: [], formula: [] };
  for (let run = 0; run < RUNS; run++) {
    await v.createTable('main', `plain${run}`, plain);
    await v.createTable('main', `formula${run}`, formula);
    await v.commit('main');
    for (const t of run % 2 ? ['formula', 'plain'] : ['plain', 'formula']) {
      const rows = Array.from({ length: N }, (_, i) => {
        const price = (i % 100) + run,
          qty = (i % 7) + 1,
          discount = i % 5;
        return {
          id: `r${String(i).padStart(6, '0')}`,
          data: {
            name: `n${i}`,
            price,
            qty,
            discount,
            total: price * qty,
            net: price * qty - discount,
            big: price * qty - discount > 1000,
          },
        };
      });
      const t0 = performance.now();
      await putAll(v, 'main', `${t}${run}`, rows);
      times[t].push(performance.now() - t0);
    }
    await v.commit('main');
  }
  const [p, fm] = [median(times.plain), median(times.formula)];
  console.log(
    `putMany ${N} rows, 3 fields, median of ${RUNS}: plain ${p.toFixed(1)} ms, formula ${fm.toFixed(1)} ms, ratio ${(fm / p).toFixed(2)} (all plain ${times.plain.map((x) => x.toFixed(0)).join(' / ')}; formula ${times.formula.map((x) => x.toFixed(0)).join(' / ')})`,
  );

  for (const [t, schema] of [
    ['plain', num],
    ['formula', f('net * 2')],
  ] as const) {
    const t0 = performance.now();
    await v.migrate('main', [{ op: 'add', table: `${t}0`, path: ['extra'], schema, default: 0 }]);
    console.log(`migrate add ${t} field to ${N} rows: ${(performance.now() - t0).toFixed(1)} ms`);
    await v.commit('main');
  }
} finally {
  await v.close();
}
