// Background job costs at scale. migration: a migration of N items (cast + add) with 8 writers putting single rows
// meanwhile: writer wait (p50, p99, max) before and during the job, job time, longest transaction. fanout: a change of
// one customer with M dependant orders (formula through a link): time until the call returns, and until the orders are fresh.
// Usage: tsx bench/async.ts migration [N=1000000] | fanout [M=100000]. Not counted.
import pg from 'pg';
import { DB, PUT_MAX, SIDE, make } from './engine.ts';
import type { Engine } from '@revisium/engine';

const [what = 'migration', size] = process.argv.slice(2);
const num = { type: 'number' },
  str = { type: 'string' };
const obj = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const pad = (i: number) => String(i).padStart(7, '0');
const draft = { branch: 'main', at: 'draft' } as const;
const ms = (t: number) => `${Math.round(performance.now() - t)} ms`;
const stats = (xs: number[]) => {
  if (!xs.length) return '0 writes';
  const s = [...xs].sort((a, b) => a - b),
    at = (p: number) => s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(1);
  return `${s.length} writes, p50 ${at(0.5)} ms, p99 ${at(0.99)} ms, max ${s.at(-1)!.toFixed(1)} ms`;
};

async function load(v: Engine, table: string, n: number, data: (i: number) => object, prefix: string) {
  for (let i = 0; i < n; i += PUT_MAX)
    await v.putMany(
      'main',
      table,
      Array.from({ length: Math.min(PUT_MAX, n - i) }, (_, k) => ({ id: `${prefix}${pad(i + k)}`, data: data(i + k) })),
    );
}

// 8 writers, each its own rows, single puts until `stop()`; old shape until refused, then the new one.
async function writers(v: Engine, n: number, stop: () => boolean, starts: number[] = []) {
  const waits: number[] = [];
  await Promise.all(
    Array.from({ length: 8 }, async (_, w) => {
      for (let k = 0, migrated = false; !stop(); k++) {
        const id = `r${pad((Math.floor(Math.random() * (n / 8)) * 8 + w) % n)}`,
          t = performance.now();
        await v
          .put('main', 'items', id, migrated ? { n: k, price: k, tag: 'w' } : { n: k, price: String(k) })
          .catch((e) => (e.code === 'invalid_data' ? (migrated = true) : Promise.reject(e)));
        waits.push(performance.now() - t);
        starts.push(t);
      }
    }),
  );
  return waits;
}

async function migrationUnderWriters(N: number) {
  const v = make(),
    api = make(DB, false),
    db = new pg.Pool({ connectionString: SIDE, options: '-c search_path=revisium' });
  try {
    await v.reset();
    await v.createTable('main', 'items', obj({ n: num, price: str }));
    let t = performance.now();
    await load(v, 'items', N, (i) => ({ n: i, price: String(i) }), 'r');
    await v.commit('main');
    console.log(`loaded ${N} rows: ${ms(t)}`);
    let end = Date.now() + 10_000;
    console.log(`writers without a job (10 s): ${stats(await writers(api, N, () => Date.now() > end))}`);
    t = performance.now();
    const id = (
      await v.migrate(
        'main',
        [
          { op: 'cast', table: 'items', path: ['price'], to: 'number' },
          { op: 'add', table: 'items', path: ['tag'], schema: str, default: 'x' },
        ],
        { wait: false },
      )
    ).job!;
    let done = false,
      longest = 0,
      what = '';
    const phases: [number, string][] = [],
      starts: number[] = []; // job phase seen at a time; when each write started
    const job = v.waitJob(id).then(() => (done = true));
    const watch = (async () => {
      while (!done) {
        const at = performance.now(),
          [r] = (
            await db.query(`select extract(epoch from now() - xact_start) * 1000 as ms, left(regexp_replace(query, '\\s+', ' ', 'g'), 90) as q
          from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle' and backend_type = 'client backend'
          order by xact_start limit 1`)
          ).rows;
        if (r && Number(r.ms) > longest) [longest, what] = [Number(r.ms), r.q];
        const [j] = (await db.query('select state, pass, plan from job where id = $1', [id])).rows;
        phases.push([
          at,
          j.state !== 'run' ? j.state : j.pass < j.plan.passes.length ? `pass ${j.pass}` : 'replay/switch',
        ]);
        await new Promise((r) => setTimeout(r, 50));
      }
    })();
    const during = await writers(api, N, () => done, starts);
    await job;
    await watch;
    const info = (await db.query('select scanned, applied, plan from job where id = $1', [id])).rows[0];
    console.log(
      `migration of ${N} rows with 8 writers: ${ms(t)} (scanned ${info.scanned}, stalled replays ${info.plan.drains ?? 0})`,
    );
    console.log(`writers during the job: ${stats(during)}`);
    const phaseAt = (t: number) => phases.findLast(([at]) => at <= t)?.[1] ?? 'new';
    for (const phase of new Set(phases.map(([, p]) => p)))
      console.log(`  ${phase}: ${stats(during.filter((_, i) => phaseAt(starts[i]) === phase))}`);
    console.log(`longest transaction seen: ${longest.toFixed(0)} ms (at: ${what})`);
    end = Date.now() + 10_000;
    console.log(`writers after the job (10 s): ${stats(await writers(api, N, () => Date.now() > end))}`);
  } finally {
    await Promise.all([v.close(), api.close(), db.end()]);
  }
}

async function fanout(M: number) {
  const v = make();
  const formula = (expression: string) => ({
    $ref: 'builtin:Formula',
    'x-with': { result: { type: 'number' }, expression },
  });
  try {
    await v.reset();
    await v.createTable('main', 'customers', obj({ discount: num }));
    await v.createTable(
      'main',
      'orders',
      obj({
        customer: { $ref: 'builtin:Link', 'x-with': { to: 'customers' } },
        price: num,
        net: formula('price * (1 - customer.discount / 100)'),
      }),
    );
    await v.putMany('main', 'customers', [
      { id: 'c0', data: { discount: 0 } },
      { id: 'c1', data: { discount: 0 } },
    ]);
    await load(v, 'orders', M, () => ({ customer: 'c0', price: 100, net: 0 }), 'o');
    await v.commit('main');
    let t = performance.now();
    await v.put('main', 'customers', 'c1', { discount: 5 });
    console.log(`put of a customer with no orders: ${ms(t)}`);
    t = performance.now();
    await v.put('main', 'customers', 'c0', { discount: 10 });
    console.log(`put of a customer with ${M} orders returned: ${ms(t)}`);
    for (const j of (await v.jobs('main')).items) await v.waitJob(j.job);
    console.log(
      `orders fresh after: ${ms(t)}; o${pad(M - 1)}.net = ${((await v.get(draft, 'orders', `o${pad(M - 1)}`))!.data as any).net}`,
    );
  } finally {
    await v.close();
  }
}

if (what === 'migration') await migrationUnderWriters(Number(size ?? 1_000_000));
else await fanout(Number(size ?? 100_000));
