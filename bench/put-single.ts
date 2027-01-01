// Single-put cost on the bench-puts schema (20 filler tables, customers with a formula, orders with a link and formulas).
// Per put: wall time, work time (the sum of the times from send to result of its statements, COMMIT excluded, measured by
// a wrapper around the pg driver) and the number of statements. 50 warm-up puts, then S measured. PROJECTS=n: n other
// projects first (an engine that has them).
// Then pages of 100 (`list`, `query`) the same way. Prints one JSON line. Usage: tsx bench/put-single.ts [S=300].
// BREAKDOWN=1: one put's statements explained one by one instead. OPS=1: commit, createTable, createProject with a
// seed, merge (reported figures, wall time). Not counted.
import pg from 'pg';
import { SIDE, make } from './shared.ts';

const S = Number(process.argv[2] ?? 300),
  WARM = 50,
  STEP = 1000 / 120;
const cur = { on: false, ms: 0, n: 0, commits: 0, log: null as null | [string, unknown[]][] };
const query = pg.Client.prototype.query as (...a: any[]) => any;
pg.Client.prototype.query = function (this: pg.Client, ...a: any[]) {
  const text: string = typeof a[0] === 'string' ? a[0] : (a[0]?.text ?? ''),
    values = Array.isArray(a[1]) ? a[1] : (a[0]?.values ?? []);
  if (cur.on) cur.log?.push([text, values]);
  const commit = /^\s*commit\b/i.test(text),
    t = performance.now();
  const done = () => {
    if (!cur.on) return;
    if (commit) cur.commits++;
    else ((cur.ms += performance.now() - t), cur.n++);
  };
  const cb = typeof a.at(-1) === 'function' ? a.length - 1 : -1;
  if (cb >= 0) {
    const f = a[cb];
    a[cb] = (...r: unknown[]) => (done(), f(...r));
    return query.apply(this, a);
  }
  const r = query.apply(this, a);
  return r && typeof r.then === 'function'
    ? r.then(
        (x: unknown) => (done(), x),
        (e: unknown) => (done(), Promise.reject(e)),
      )
    : r;
} as any;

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
const mean = (x: number[]) => x.reduce((s, y) => s + y, 0) / x.length;
const draft = { branch: 'main', at: 'draft' } as const;

// Runs `op` WARM + S times; wall time, work time and statement count of the measured S.
async function measure(op: (i: number) => Promise<unknown>) {
  const wall: number[] = [],
    work: number[] = [],
    stmts: number[] = [];
  for (let i = 0; i < WARM + S; i++) {
    Object.assign(cur, { on: true, ms: 0, n: 0, commits: 0 });
    const t = performance.now();
    await op(i);
    const w = performance.now() - t;
    cur.on = false;
    if (i < WARM) continue;
    (wall.push(w), work.push(cur.ms), stmts.push(cur.n));
  }
  const onStep = wall.filter((w) => Math.abs(w / STEP - Math.round(w / STEP)) * STEP <= 0.05 * w).length / wall.length;
  return {
    wallMean: mean(wall),
    wallMedian: [...wall].sort((x, y) => x - y)[wall.length >> 1],
    workMean: mean(work),
    stmts: [Math.min(...stmts), Math.max(...stmts)],
    onStep,
  };
}

// Each statement of one put, explained in a transaction of its own client, rolled back: buffers and rows filtered out.
async function breakdown(put: () => Promise<unknown>) {
  cur.log = [];
  Object.assign(cur, { on: true });
  await put();
  cur.on = false;
  const c = new pg.Client({ connectionString: SIDE, options: '-c search_path=revisium' });
  await c.connect();
  const out = [];
  try {
    await c.query('begin');
    for (const [text, values] of cur.log) {
      if (/^\s*(begin|commit|rollback)\b/i.test(text)) continue;
      if (/^\s*set\b/i.test(text)) {
        await c.query(text, values);
        continue;
      }
      const plan = (
        await c.query('explain (analyze, buffers, costs off, timing off, summary off) ' + text, values)
      ).rows
        .map((r) => r['QUERY PLAN'])
        .join('\n');
      const sum = (re: RegExp) => [...plan.matchAll(re)].reduce((s, m) => s + Number(m[1]), 0);
      out.push({
        sql: text.replace(/\s+/g, ' ').slice(0, 90),
        buffers:
          Number(/Buffers: shared hit=(\d+)/.exec(plan)?.[1] ?? 0) +
          Number(/Buffers: shared hit=\d+ read=(\d+)/.exec(plan)?.[1] ?? 0),
        removed: sum(/Rows Removed by (?:Filter|Join Filter|Index Recheck): (\d+)/g),
      });
    }
  } finally {
    await c.query('rollback');
    await c.end();
  }
  return out;
}

const v = make();
try {
  await v.reset();
  const others = Number(process.env.PROJECTS ?? 0);
  for (let i = 0; i < others && 'createProject' in v; i++)
    await (v as any).createProject(`other${i}`, { tables: { t: { type: 'object' } } });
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
  const put = (i: number) =>
    v.put('main', 'orders', `s${i}`, { customer: `c${i % 100}`, price: i, qty: 2, total: 0, net: 0 });
  if (process.env.BREAKDOWN) {
    for (let i = 0; i < WARM; i++) await put(i);
    console.log(JSON.stringify(await breakdown(() => put(WARM))));
  } else if (process.env.OPS) {
    const time = async (op: (i: number) => Promise<unknown>, n = 20) => {
      const t: number[] = [];
      for (let i = 0; i < n; i++) {
        const s = performance.now();
        await op(i);
        t.push(performance.now() - s);
      }
      return mean(t.slice(3));
    };
    const r: Record<string, number> = {};
    const commits: number[] = [];
    for (let i = 0; i < 20; i++) {
      for (let k = 0; k < 10; k++) await put(2000 + i * 10 + k);
      const s = performance.now();
      await v.commit('main');
      commits.push(performance.now() - s);
    }
    r.commit10 = mean(commits.slice(3));
    r.createTable = await time((i) => v.createTable('main', `x${i}`, obj({ a: str })));
    if ('createProject' in v)
      r.createProjectSeed = await time((i) =>
        (v as any).createProject(`seeded${i}`, {
          definitions: [{ name: 'Money', schema: num }],
          tables: { a: obj({ m: { $ref: 'project:Money' } }), b: obj({ n: num }) },
        }),
      );
    const merges: number[] = [];
    for (let i = 0; i < 20; i++) {
      await v.fork(`f${i}`, { branch: 'main', at: 'head' });
      await v.put(`f${i}`, 'customers', `c${i}`, { name: `m${i}`, discount: 1, rate: 0 });
      await v.commit(`f${i}`);
      const s = performance.now();
      await v.merge('main', { branch: `f${i}`, at: 'head' });
      merges.push(performance.now() - s);
      await v.commit('main');
    }
    r.merge = mean(merges.slice(3));
    console.log(JSON.stringify(r));
  } else {
    // Both sides alike: settle the statistics after setup, so autovacuum does not land inside one side's measured loop.
    const c = new pg.Client({ connectionString: SIDE, options: '-c search_path=revisium' });
    await c.connect();
    await c.query('vacuum analyze');
    await c.end();
    const p = await measure(put);
    await v.commit('main');
    let after = '';
    const list = await measure(async () => {
      const rows = (await v.list(draft, 'orders', { after, limit: 100 })).items;
      after = rows.length === 100 ? rows[99].id : '';
    });
    after = '';
    const query = await measure(async () => {
      const rows = (await v.query(draft, 'orders', { take: 100, ...(after ? { after } : {}) })).items;
      after = rows.length === 100 ? rows[99].id : '';
    });
    console.log(JSON.stringify({ put: p, list, query, puts: S }));
  }
} finally {
  await v.close();
}
