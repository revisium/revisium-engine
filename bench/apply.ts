// Export and import costs: export and import of N rows against putMany (io); apply of a 1% release, then the first
// compare page (release); the same against 200k more target-only rows (wide); with a field added, with mirror
// (variants).
// Per job step: seconds (the job row polled); peak heap and RSS of the process (the worker runs in it).
// Usage: tsx bench/apply.ts <io|release|wide|variants> [N=100000]. Database: DATABASE_URL. Not counted.
// `source N rows (putMany)` and `putMany N rows` load in calls of 2,000 (putMany's cap; 5,000 before it).
import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { ApplyResult, Project } from '@revisium/engine';
import { CATALOG } from '../src/engine/versioning/versions/store/fragments.ts';
import { DB, PUT_MAX, SIDE, make, putAll } from './engine.ts';

const mode = process.argv[2] ?? 'io',
  N = Number(process.argv[3] ?? 100_000),
  TMP = join(process.env.PACKAGES ?? tmpdir(), 'revisium-bench-apply', String(process.pid)); // per run: runs may overlap
const str = { type: 'string' },
  num = { type: 'number' };
const obj = (p: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(p),
  properties: p,
});
const ITEMS = obj({
  title: str,
  price: num,
  cat: { $ref: 'builtin:Link', 'x-with': { to: 'cats' } },
  total: { $ref: 'builtin:Formula', 'x-with': { result: { type: 'number' }, expression: 'price * 2' } },
});
const item = (i: number, v = 0) => ({
  title: `item ${i}${v ? ` v${v}` : ''}`,
  price: (i % 1000) + v,
  cat: `c${i % 10}`,
  total: 0,
});
const id = (i: number) => `i${String(i).padStart(7, '0')}`;
const db = new pg.Pool({ connectionString: SIDE, options: '-c search_path=revisium' });
const e = make(DB);
let peak = { heap: 0, rss: 0 };
const sampler = setInterval(() => {
  const m = process.memoryUsage();
  peak = { heap: Math.max(peak.heap, m.heapUsed), rss: Math.max(peak.rss, m.rss) };
}, 20);
const mb = (x: number) => `${(x / 2 ** 20).toFixed(0)} MB`;
const s = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
async function timed<T>(what: string, fn: () => Promise<T>): Promise<T> {
  peak = { heap: 0, rss: 0 };
  const t = performance.now(),
    out = await fn();
  console.log(`${what}: ${s(performance.now() - t)} (peak heap ${mb(peak.heap)}, rss ${mb(peak.rss)})`);
  return out;
}
const dir = (name: string) => (rmSync(`${TMP}/${name}`, { recursive: true, force: true }), `${TMP}/${name}`);

async function fill(p: Project, from: number, to: number, v = 0, prefix = '') {
  for (let i = from; i < to; i += PUT_MAX)
    await p.putMany(
      'main',
      'items',
      Array.from({ length: Math.min(PUT_MAX, to - i) }, (_, k) => ({ id: prefix + id(i + k), data: item(i + k, v) })),
    );
}
async function source(p: Project, n: number) {
  await p.createTable('main', 'cats', obj({ name: str }));
  await p.putMany(
    'main',
    'cats',
    Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, data: { name: `cat ${i}` } })),
  );
  await p.createTable('main', 'items', ITEMS);
  await fill(p, 0, n);
  return (await p.commit('main')).rev;
}

// A job run with its step times: passes as the job row names them, from the moment a pass starts to the next.
async function stepped(p: Project, run: () => Promise<string>) {
  peak = { heap: 0, rss: 0 };
  const t0 = performance.now(),
    jid = await run(),
    steps = new Map<string, number>();
  let last = { name: 'queued', at: t0 };
  for (;;) {
    const {
      rows: [j],
    } = await db.query(`select state, pass, plan->'passes'->pass->>'step' as step from job where id = $1`, [jid]);
    const name = j.state === 'run' ? (j.step ?? 'switch') : j.state;
    if (name !== last.name) {
      steps.set(last.name, (steps.get(last.name) ?? 0) + performance.now() - last.at);
      last = { name, at: performance.now() };
    }
    if (!['new', 'run', 'sweep', 'clean'].includes(j.state)) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await p.waitJob(jid);
  const total = performance.now() - t0;
  console.log(
    `  total ${s(total)}, peak heap ${mb(peak.heap)}, rss ${mb(peak.rss)}; steps: ${[...steps].map(([k, v]) => `${k} ${s(v)}`).join(', ')}`,
  );
  return { total, job: await p.job(jid) };
}

// prod = an import of r1, committed; the source then makes a 1% release (100 created, 10 renamed, the rest edited).
async function release(n: number, o: { native?: number; field?: boolean } = {}) {
  await e.reset();
  const r1 = await timed(`source ${n} rows (putMany)`, () => source(e, n));
  const d1 = dir('r1'),
    s1 = await e.export({ rev: r1 }, d1);
  await e.createProject('prod');
  const prod = await e.project('prod');
  await prod.import('main', d1, s1);
  await prod.commit('main');
  if (o.native) {
    await timed(`prod: ${o.native} target-only rows`, () => fill(prod, 0, o.native!, 0, 'n'));
    await prod.commit('main');
  }
  const k = Math.round(n / 100);
  await putAll(
    e,
    'main',
    'items',
    Array.from({ length: k - 110 }, (_, j) => ({ id: id((j * 97) % n), data: item((j * 97) % n, 1) })),
  );
  await e.putMany(
    'main',
    'items',
    Array.from({ length: 100 }, (_, j) => ({ id: `new${j}`, data: item(j, 2) })),
  );
  for (let j = 0; j < 10; j++) await e.rename('main', 'items', id(n - 1 - j), `renamed${j}`);
  if (o.field) await e.migrate('main', [{ op: 'add', table: 'items', path: ['stock'], schema: num, default: 0 }]);
  const r2 = (await e.commit('main')).rev,
    d2 = dir('r2'),
    s2 = await e.export({ rev: r2 }, d2);
  return { prod, d2, s2, changed: k };
}

async function importOf(d: string, sum: string) {
  await e.createProject(`empty${Date.now()}`);
  const p = (await e.projects())
      .map((x) => x.name)
      .filter((x) => x.startsWith('empty'))
      .sort()
      .at(-1)!,
    q = await e.project(p);
  console.log(`import of the package into an empty project:`);
  return stepped(q, async () => (await q.import('main', d, sum, { wait: false })).job!);
}

try {
  if (mode === 'io') {
    for (const n of [1_000, N]) {
      await e.reset();
      const r = await timed(`putMany ${n} rows`, () => source(e, n));
      const d = dir('io'),
        sum = await timed(`export ${n} rows`, () => e.export({ rev: r }, d));
      const {
        rows: [v],
      } = await db.query(
        `select pg_size_pretty(sum(pg_column_size(v.*))) as s from ver v where v.tbl = (select uid from ver where id = 'items' and tbl = '${CATALOG}' limit 1)`,
      );
      console.log(`  package ${execSync(`du -sh ${d}`).toString().split('\t')[0]}; the table's rows in ver ${v.s}`);
      await importOf(d, sum);
    }
  }
  if (mode === 'release' || mode === 'wide' || mode === 'variants') {
    const runs =
      mode === 'variants'
        ? [
            { field: true, what: 'a field added' },
            { mirror: true, what: 'mirror' },
          ].filter((r) => !process.env.ONLY || r.what.startsWith(process.env.ONLY))
        : [{ native: mode === 'wide' ? 200_000 : 0, what: mode }];
    for (const o of runs as { native?: number; field?: boolean; mirror?: boolean; what: string }[]) {
      const { prod, d2, s2, changed } = await release(N, o);
      console.log(
        `${o.what}: apply of a ${changed}-row release to ${N} rows${o.native ? ` + ${o.native} target-only` : ''}:`,
      );
      const a = await stepped(
        prod,
        async () => (await prod.apply('main', d2, s2, { wait: false, mirror: o.mirror })).job!,
      );
      const report = a.job.result as ApplyResult,
        diff = await prod.diff({ branch: 'main', at: 'head' }, { branch: 'main', at: 'draft' });
      const {
        rows: [v],
      } = await db.query(
        `select count(*)::int as n from ver v join branch b on b.id = v.branch where b.project = (select id from project where name = 'prod') and v.seq = b.draft`,
      );
      console.log(
        `  report ${JSON.stringify(report.rows.items)}; versions at the Draft number ${v.n}; diff rows ${diff.filter((c) => c.id !== undefined).length}`,
      );
      if (mode === 'release') {
        await timed('first page of compare(head, draft) after the release', () =>
          prod.compare({ branch: 'main', at: 'head' }, { branch: 'main', at: 'draft' }, { limit: 100 }),
        );
      }
      if (mode !== 'variants') {
        const i = await importOf(d2, s2);
        console.log(`  ratio apply / import: ${(a.total / i.total).toFixed(2)}`);
      }
    }
  }
} finally {
  clearInterval(sampler);
  await e.close();
  await db.end();
  rmSync(TMP, { recursive: true, force: true });
}
