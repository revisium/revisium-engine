// Retention numbers. Sections, all by default or named:
//   steady — keepLast 10, 100 rows per commit: a run at (10k rows, 20 revisions) vs (1M rows, 1000), paired.
//   groups — two removed groups fixed, the kept writes between them ×100: versions read.
//   writer — a writer committing during a run's decision, 100 vs 100k kept revisions: its longest wait.
//   commit — commit p50 with and without a policy in force, paired.
//   purge  — versions per second of a purge at 100k and 1M.
// Limit for steady, groups, writer and commit: the larger case costs at most 2× the smaller.
// Usage: tsx bench/retention.ts [section…]. SCALE (default 1) multiplies the row and revision counts (0.01 for a quick run).
// Not counted. The sweep's per-chunk work: operations/retention/store/squash.perf.test.ts.
import pg from 'pg';
import type { Engine, Project } from '@revisium/engine';
import { DB, SIDE, make, putAll } from './shared.ts';

const SCALE = Number(process.env.SCALE ?? 1),
  scaled = (x: number) => Math.max(1, Math.round(x * SCALE));

const db = new pg.Pool({ connectionString: SIDE, options: '-c search_path=revisium' });
const q = async (text: string, values?: unknown[]) => (await db.query(text, values)).rows;
const T = {
  type: 'object',
  additionalProperties: false,
  required: ['x'],
  properties: { x: { type: 'number' }, color: { type: 'string' } },
};
const ms = (t: bigint) => Number(process.hrtime.bigint() - t) / 1e6;
const p50 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const out: Record<string, unknown> = {};
const open: Engine[] = [];
const engine = (worker = true) => (open.push(make(DB, worker)), open.at(-1)!);

const branchOf = async (project: string) =>
  (
    await q(`select b.id from branch b join project p on p.id = b.project where p.name = $1 and b.name = 'main'`, [
      project,
    ])
  )[0].id as number;
const tableOf = async (b: number, name: string) =>
  (
    await q(
      `select uid from ver where branch = $1 and tbl = '00000000-0000-0000-0000-000000000000' and id = $2 limit 1`,
      [b, name],
    )
  )[0].uid as string;
// n new rows (ids `${prefix}0000001`…) written into the Draft of branch b by one statement, as an import's load would.
async function rows(b: number, tbl: string, n: number, prefix = 'r') {
  const c = await db.connect();
  await c.query(`begin; set local revisium.bulk = 'on'`);
  await c.query(
    `insert into ver (tbl, uid, seq, branch, id, data, created, updated) select $1, gen_random_uuid(), (select draft from branch where id = $2), $2,
    $3 || lpad(i::text, 7, '0'), jsonb_build_object('x', i, 'color', case when i % 10 = 0 then 'red' else 'blue' end), '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z' from generate_series(1, $4) i`,
    [tbl, b, prefix, n],
  );
  await c.query('commit');
  c.release();
  await q('analyze ver');
}
async function shop(e: Engine, name: string, n: number) {
  await e.createProject(name, { tables: { t: T } });
  const p = await e.project(name),
    b = await branchOf(name);
  await p.put('main', 't', 'z', { x: 0 });
  await rows(b, await tableOf(b, 't'), n);
  await p.commit('main');
  return { p, b };
}
const change = async (p: Project, n: number, total: number, k: number) =>
  putAll(
    p,
    'main',
    't',
    Array.from({ length: n }, (_, i) => ({
      id: `r${String(1 + ((k * 7919 + i * 104729) % total)).padStart(7, '0')}`,
      data: { x: k, color: 'blue' },
    })),
  );

const sections: Record<string, () => Promise<void>> = {
  async purge() {
    const e = engine(true);
    for (const [name, size] of [
      ['100k', 100_000],
      ['1M', 1_000_000],
    ] as const) {
      await e.reset();
      await shop(e, `purge${name}`, scaled(size));
      const b = await branchOf(`purge${name}`),
        n = (await q('select count(*)::int as n from ver where branch = $1', [b]))[0].n;
      await e.deleteProject(`purge${name}`);
      const t = process.hrtime.bigint();
      await e.purgeProject(`purge${name}`);
      out[`purge: ${name} project (versions, ms, versions/s)`] = [n, Math.round(ms(t)), Math.round(n / (ms(t) / 1000))];
    }
  },

  async steady() {
    const e = engine(true);
    await e.reset();
    const sizes = [
        ['small', scaled(10_000), 20],
        ['large', scaled(1_000_000), Math.max(20, scaled(1000))],
      ] as const,
      run: Record<string, Project> = {};
    for (const [name, rows, revs] of sizes) {
      const { p } = await shop(e, `steady-${name}`, rows);
      for (let k = 1; k < revs; k++) (await change(p, 100, rows, k), await p.commit('main'));
      await p.squash('main', { policy: { keepLast: 10 } });
      run[name] = p;
    }
    const times: Record<string, number[]> = { small: [], large: [] },
      scanned: Record<string, number[]> = { small: [], large: [] };
    for (let i = 0; i < 15; i++)
      for (const [name, rows] of i % 2 ? [...sizes].reverse() : sizes) {
        const p = run[name];
        await change(p, 100, rows, 5000 + i);
        await p.commit('main');
        const t = process.hrtime.bigint();
        await p.squash('main', { policy: { keepLast: 10 } });
        times[name].push(ms(t));
        scanned[name].push(
          Number(
            (
              await q(`select scanned from job where kind = 'squash' and branch = $1 order by id desc limit 1`, [
                await branchOf(`steady-${name}`),
              ])
            )[0].scanned,
          ),
        );
      }
    out['steady: run p50 ms (small, large, ratio)'] = [
      p50(times.small),
      p50(times.large),
      +(p50(times.large) / p50(times.small)).toFixed(2),
    ].map((x) => +x.toFixed(2));
    out['steady: versions visited p50 (small, large)'] = [p50(scanned.small), p50(scanned.large)];
  },

  async groups() {
    const e = engine(true);
    await e.reset();
    const res: Record<string, unknown> = {};
    for (const [name, between] of [
      ['x1', 100],
      ['x100', 10_000],
    ] as const) {
      const { p, b } = await shop(e, `groups-${name}`, 20_000);
      const step = async (rows: number, k: number, pin?: string) => {
        await change(p, rows, 20_000, k);
        const r = (await p.commit('main')).rev;
        if (pin) await p.pin(String(r), pin);
      };
      await step(100, 1, 'k1');
      await step(100, 2);
      await step(100, 3, 'k2');
      await step(between, 4, 'between');
      await step(100, 5, 'k3');
      await step(100, 6);
      await step(100, 7);
      const t = process.hrtime.bigint();
      await p.squash('main', { policy: { keepLast: 1 } });
      res[name] = {
        ms: +ms(t).toFixed(1),
        visited: Number(
          (await q(`select scanned from job where kind = 'squash' and branch = $1 order by id desc limit 1`, [b]))[0]
            .scanned,
        ),
      };
    }
    out['groups: writes between ×1 vs ×100'] = res;
  },

  async writer() {
    const e = engine(true);
    await e.reset();
    const res: Record<string, unknown> = {};
    for (const [name, kept] of [
      ['100', 100],
      ['100k', scaled(100_000)],
    ] as const) {
      const { p, b } = await shop(e, `writer-${name}`, 1000);
      const first = (await q('select min(seq) as s from rev where branch = $1', [b]))[0].s;
      await q(
        `insert into rev (seq, branch, at, pin) select $2::bigint - i, $1, now() - interval '1 day', 'kept' from generate_series(1, $3) i`,
        [b, first, kept],
      );
      const waits: number[] = [],
        evaluated: number[] = [];
      for (let trial = 0; trial < 5; trial++) {
        for (let k = 0; k < 50; k++) (await p.put('main', 't', `w${k}`, { x: trial }), await p.commit('main'));
        const t0 = process.hrtime.bigint(),
          job = (await p.squash('main', { policy: { keepLast: 1 }, wait: false })).job!;
        let worst = 0;
        for (let k = 0; (await q('select state from job where id = $1', [job]))[0].state !== 'done'; k++) {
          await p.put('main', 't', 'writer', { x: k });
          const t = process.hrtime.bigint();
          await p.commit('main');
          worst = Math.max(worst, ms(t));
        }
        (waits.push(worst), evaluated.push(ms(t0)));
      }
      res[name] = {
        'longest commit during a run, p50 of 5 (ms)': +p50(waits).toFixed(1),
        'run ms p50': +p50(evaluated).toFixed(1),
      };
    }
    out['writer: kept revisions 100 vs 100k'] = res;
  },

  async commit() {
    const e = engine(true);
    await e.reset();
    const { p: on } = await shop(e, 'commit-policy', scaled(10_000)),
      { p: off } = await shop(e, 'commit-none', scaled(10_000));
    await on.setRetention({ keepLast: 10 });
    const t: Record<string, number[]> = { on: [], off: [] };
    for (let i = 0; i < 200; i++)
      for (const [k, p] of i % 2
        ? ([
            ['off', off],
            ['on', on],
          ] as const)
        : ([
            ['on', on],
            ['off', off],
          ] as const)) {
        await p.put('main', 't', `c${i % 20}`, { x: i });
        const s = process.hrtime.bigint();
        await p.commit('main');
        t[k].push(ms(s));
      }
    out['commit: p50 ms (policy, none, ratio)'] = [p50(t.on), p50(t.off), p50(t.on) / p50(t.off)].map(
      (x) => +x.toFixed(2),
    );
  },
};

const want = process.argv.slice(2);
for (const [name, fn] of Object.entries(sections)) {
  if (want.length && !want.includes(name)) continue;
  const t = Date.now();
  await fn();
  console.error(`${name}: ${Date.now() - t} ms`);
}
for (const e of open) await e.close().catch(() => undefined);
await db.end();
console.log(JSON.stringify(out, null, 1));
process.exit(0);
