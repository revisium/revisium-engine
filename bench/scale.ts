// The scale bench: one driver for the whole measurement matrix. Not a test, not counted.
// Usage: pnpm run bench:scale -- <mode> [N] [arg]
//   seed N              customers (100) + t (N rows, link + formula + 3 indexes), commit, 9 commits of 0.1 % (10 revisions)
//   reads N             reads on the seed (worker off; nothing written); CORE=1: get/list/query only
//   writes N            single and many-row writes, commits, partial, revert, Draft stamp; CORE=1: put/commit
//   migrate N           add + commit, rename + compare + full revert, cast + commit
//   migrate2 N          the rest of `migrate` on a copy left with the rename in its Draft (RUN_ON=<that database>)
//   merge N             fork, change K rows, commit, merge into main, revert main
//   porting N           export Head, import into a new project, apply a 1 % release
//   history N R         R more commits of 10 rows (one hot row), then history/compare/old reads, then a retention squash
//   projects P          P projects of 1,000 rows each, then catalog reads, writes and merge in the last one
//   writers N W kind    W writers for 10 s, put of own rows; kind: branch | branches | projects
//   index N             ensureIndex on `name` with 10 writers before / during
//   seals N             seal time after commits of 10 / 1k / 10k / 100k superseding rows
//   explain N ops       one call of each op (get,list,deep,query,score,upto,search,tablehistory,put,putnew,commit) with
//                       auto_explain on a fresh engine (RUN_ON a copy for the writes)
//   probe N [ops]       one run of each worst item (count,deep,partial,revert,patch501,where,commitmig,compare,squash,apply),
//                       for auto_explain
// Databases (on the server of DATABASE_URL; BENCH_PREFIX, default `bench`): `seed` makes <prefix>_seed_<N> afresh (then
// `vacuum analyze`), and any other mode seeds it first when it is missing; `reads` runs on it; `projects` on a fresh <prefix>_projects; every other mode on a fresh copy of the
// seed, <prefix>_run_<N> (`create database … template`), or on RUN_ON as it is.
// Each measurement: one JSON line { mode, N, op, reps, median, p95, min, max, rows?, rowsPerSec?, note?, samples? } (ms) appended to
// OUT (default <tmp>/revisium-bench-scale.jsonl), and a readable line on stdout.
// putMany takes at most 2,000 rows a call: every load goes in calls of 2,000 (10,000 before the cap). So the op
// `seed putMany (chunks of 10k)` keeps its name but is now chunks of 2,000, and `putMany B existing rows (Draft)` is
// B rows in calls of 2,000; neither is comparable with runs before the cap.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { At, Engine, Project } from '@revisium/engine';
import { PUT_MAX, copyDatabase, databaseExists, make, putAll, settle as settled, urlOf } from './shared.ts';

const [mode, a1 = '10000', a2 = '', a3 = ''] = process.argv.slice(2),
  N = Number(a1);
const PREFIX = process.env.BENCH_PREFIX ?? 'bench',
  SEED = `${PREFIX}_seed_${N}`;
const DB = urlOf(
  process.env.RUN_ON ??
    (mode === 'seed' || mode === 'reads' ? SEED : mode === 'projects' ? `${PREFIX}_projects` : `${PREFIX}_run_${N}`),
);
const OUT = process.env.OUT ?? join(tmpdir(), 'revisium-bench-scale.jsonl'),
  CORE = !!process.env.CORE,
  HEAVY = Number(process.env.HEAVY_REPS ?? 5); // reps of the reads linear in the table (exact counts, row counts, long diff)
const TMP = join(process.env.PACKAGES ?? tmpdir(), 'revisium-bench-scale', String(process.pid));
const num = { type: 'number' },
  str = { type: 'string' };
const obj = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const SCHEMA = {
  ...obj({
    name: str,
    score: num,
    qty: num,
    specs: obj({ weight: num, color: str }),
    tags: { type: 'array', items: str },
    customer: { $ref: 'builtin:Link', 'x-with': { to: 'customers' } },
    total: {
      $ref: 'builtin:Formula',
      'x-with': { result: { type: 'number' }, expression: 'score * 2' },
    },
  }),
  'x-indexes': [
    { fields: [['score']] },
    {
      fields: [
        ['specs', 'color'],
        ['specs', 'weight'],
      ],
    },
    { kind: 'search' },
  ],
};
const SMALL = obj({ name: str, score: num });
const COLORS = ['red', 'green', 'blue', 'black'],
  WORDS = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma', 'kappa', 'theta'];
// name: one of 8 words (12.5 %), m<i%100> (1 %), r<i%1000> (0.1 %); score < 1000 = 1 % of the rows.
const row = (i: number, k = 0) => ({
  name: `${WORDS[i % 8]} m${i % 100} r${i % 1000}`,
  score: (i * 7919 + k * 31) % 100_000,
  qty: i % 7,
  specs: { weight: (i * 104729 + k) % 100_000, color: COLORS[(i >> 2) % 4] },
  tags: ['a', `g${i % 10}`],
  customer: `c${i % 100}`,
  total: 0,
});
const id = (i: number) => `r${String(i).padStart(8, '0')}`;
const rnd = (n: number) => Math.floor(Math.random() * n);
const draft = { branch: 'main', at: 'draft' } as const,
  head = { branch: 'main', at: 'head' } as const;

// ---- the seal, job progress, I/O share, wait samples. One side connection, not the engine's pool.
const side = new pg.Client(DB);
const sql = async (text: string, values?: unknown[]) => (await side.query(text, values)).rows;
const sealing = async () =>
  Number(
    (
      await sql(
        `select count(*) n from revisium.job where kind = 'seal' and state not in ('done', 'failed', 'cancelled')`,
      )
    )[0].n,
  );
// Waits until no seal is unfinished; returns the ms waited (a polling bound of 50 ms).
async function settle(label?: string, from = performance.now()) {
  const waits = label ? sample() : null;
  while (await sealing()) await new Promise((r) => setTimeout(r, 50));
  const ms = performance.now() - from,
    w = await waits?.stop();
  if (label) rec(label, [ms], { note: `waits ${w}` });
  return ms;
}
// The last finished non-seal job: its estimate against what it read.
async function jobTotals(label: string) {
  const [j] = await sql(
    `select kind, total, scanned, applied from revisium.job where kind <> 'seal' order by id desc limit 1`,
  );
  if (j)
    rec(`${label}: job total vs scanned`, [0], {
      note: `${j.kind} total ${j.total}, scanned ${j.scanned}, applied ${j.applied}`,
    });
}
// pg_stat_database of this database around fn: share of statement time spent in block I/O (track_io_timing on the database).
async function io(label: string, fn: () => Promise<unknown>) {
  const snap = async () =>
    (
      await sql(
        `select blk_read_time r, blk_write_time w, active_time a, blks_read br, blks_hit bh from pg_stat_database where datname = current_database()`,
      )
    )[0];
  await sql('select pg_stat_clear_snapshot()');
  const a = await snap(),
    waits = sample(),
    t = performance.now();
  await fn();
  const ms = performance.now() - t,
    w = await waits.stop();
  await sql('select pg_stat_clear_snapshot()');
  const b = await snap(),
    d = (k: string) => Number(b[k]) - Number(a[k]);
  const ioMs = d('r') + d('w');
  rec(label, [ms], {
    note: `I/O ${Math.round(ioMs)} ms of ${Math.round(d('a'))} ms statement time (${Math.round((100 * ioMs) / Math.max(1, d('a')))} %), blocks read ${d('br')}, hit ${d('bh')}; waits ${w}`,
  });
}
// Samples wait events of this database's active backends every 200 ms; stop() returns the tally (CPU = no wait event).
function sample() {
  const tally = new Map<string, number>();
  let on = true;
  const loop = (async () => {
    const c = new pg.Client(DB);
    await c.connect();
    while (on) {
      const { rows } = await c.query(
        `select coalesce(wait_event_type || ':' || wait_event, 'CPU') w from pg_stat_activity where datname = current_database() and state = 'active' and pid <> pg_backend_pid()`,
      );
      for (const { w } of rows) tally.set(w, (tally.get(w) ?? 0) + 1);
      await new Promise((r) => setTimeout(r, 200));
    }
    await c.end();
  })();
  return {
    stop: async () => {
      on = false;
      await loop;
      return [...tally]
        .sort((x, y) => y[1] - x[1])
        .slice(0, 6)
        .map(([k, n]) => `${k} ${n}`)
        .join(', ');
    },
  };
}
// Revert progress: time to clean the first and the last 10 % of its rows (job scanned against total, polled every 250 ms).
function deciles() {
  let on = true,
    first = 0,
    last = 0,
    t0 = 0,
    t90 = 0,
    total = 0,
    below90 = 0;
  const loop = (async () => {
    const start = performance.now();
    while (on) {
      const [j] = await sql(`select scanned, total from revisium.job where kind = 'revert' order by id desc limit 1`);
      if (j && Number(j.total) > 0) {
        total = Number(j.total);
        const f = Number(j.scanned) / total,
          now = performance.now() - start;
        if (!t0 && f > 0) t0 = now;
        if (!first && f >= 0.1) first = now - t0;
        if (f < 0.9) below90 = now;
        if (!t90 && f >= 0.9) t90 = now;
        if (f >= 1 && t90 && !last) last = now - t90;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
  // The job may end between two polls: then the last decile is bounded by the last poll below 90 % (marked ≤).
  return async (ms: number) => {
    on = false;
    await loop;
    const bound = !t90;
    if (t90 && !last) last = ms - t90;
    if (bound) last = ms - below90;
    return `revert of ${total} rows: first 10 % ${Math.round(first)} ms, last 10 % ${bound ? '≤ ' : ''}${Math.round(last)} ms`;
  };
}
// A commit right after a job, with 20 ms samples of every backend of the database and the server's own
// processes (checkpointer, WAL writer, autovacuum), and the host's dirty page cache before it.
async function afterJob(label: string, fn: () => Promise<unknown>) {
  const tally = new Map<string, number>(),
    c = new pg.Client(DB);
  await c.connect();
  const dirty = readFileSync('/proc/meminfo', 'utf8')
    .split('\n')
    .filter((l) => /^(Dirty|Writeback):/.test(l))
    .map((l) => l.replace(/\s+/g, ' '))
    .join(', ');
  let on = true;
  const loop = (async () => {
    while (on) {
      const { rows } =
        await c.query(`select a.backend_type bt, coalesce(a.wait_event_type || ':' || a.wait_event, 'CPU') w, left(regexp_replace(a.query, '\\s+', ' ', 'g'), 60) q
        from pg_stat_activity a where pid <> pg_backend_pid() and (datname = current_database() or datname is null) and coalesce(a.state, '') <> 'idle'
          and a.backend_type not in ('logical replication launcher', 'autovacuum launcher', 'checkpointer', 'background writer', 'walwriter')
           or a.backend_type in ('checkpointer', 'background writer', 'walwriter') and a.wait_event not in ('CheckpointerMain', 'BgwriterHibernate', 'BgwriterMain', 'WalWriterMain')`);
      for (const r of rows) {
        const k = `${r.bt === 'client backend' ? '' : r.bt + ' '}${r.w}${r.bt === 'client backend' ? ' [' + r.q + ']' : ''}`;
        tally.set(k, (tally.get(k) ?? 0) + 1);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  })();
  const ms = await time(fn);
  on = false;
  await loop;
  await c.end();
  rec(label, [ms], {
    note: `20 ms samples: ${
      [...tally]
        .sort((x, y) => y[1] - x[1])
        .slice(0, 6)
        .map(([k, n]) => `${k} ${n}`)
        .join('; ') || 'none'
    }; host ${dirty}`,
  });
}
// The job estimate's sample (store/generation.ts estimate: a primary key walk with a heap fetch per
// entry) explained with buffers, by the side connection.
async function sampleExplain(label: string, tbl: string) {
  const rows = await sql(
    `explain (analyze, buffers, format json) select count(*) from (select * from revisium.ver v where v.tbl = $1 order by v.uid limit 5000) v`,
    [tbl],
  );
  const pl = rows[0]['QUERY PLAN'][0],
    b = (x: any) => `hit ${x['Shared Hit Blocks']}, read ${x['Shared Read Blocks']}`;
  rec(label, [pl['Execution Time']], { note: `buffers ${b(pl.Plan)}` });
}
// With AUTOVACUUM_WAIT=1: the time from the commit's end until autovacuum has processed `ver` (its runs that end
// after the seal, polled every second, up to AUTOVACUUM_WAIT_MIN, default 60 min), then the first count and
// estimate after it.
async function vacuumed(v: Project, tbl: string, from: number) {
  const st = async () =>
    (
      await sql(
        `select n_dead_tup::bigint d, autovacuum_count::int c, (select phase || ' ' || heap_blks_scanned || '/' || heap_blks_total from pg_stat_progress_vacuum where relid = 'revisium.ver'::regclass) p from pg_stat_user_tables where relid = 'revisium.ver'::regclass`,
      )
    )[0];
  await sql('select pg_stat_clear_snapshot()');
  const s0 = await st(),
    runs: string[] = [];
  let c = s0.c,
    running = s0.p as string | null;
  const t0 = performance.now();
  rec('autovacuum: ver after the reads', [t0 - from], {
    note: `dead ${s0.d}, autovacuum runs ${s0.c}, running ${running ?? 'no'}`,
  });
  while (performance.now() - t0 < Number(process.env.AUTOVACUUM_WAIT_MIN ?? 60) * 60_000) {
    await new Promise((r) => setTimeout(r, 1000));
    await sql('select pg_stat_clear_snapshot()');
    const x = await st();
    if (x.c > c)
      runs.push(`run ended at ${Math.round((performance.now() - from) / 1000)} s after the commit, dead then ${x.d}`);
    c = x.c;
    running = x.p;
    if (x.c > s0.c && !running && Number(x.d) < Math.max(10_000, Number(s0.d) / 10)) break;
  }
  const end = await st();
  rec('autovacuum: has processed ver (ms after the commit)', [performance.now() - from], {
    note: `${runs.join('; ') || 'no run ended'}; dead now ${end.d}`,
  });
  await explained('autovacuum: count all upTo 10000 after it', (e) => e.count(head, 't', { upTo: 10_000 }));
  await sampleExplain('autovacuum: estimate sample after it', tbl);
}

// One call on a fresh engine whose connections load auto_explain (analyze, buffers, every statement), set on the database
// for that engine only (top-level statements); the plans go to the server log between two `P10M` marks. The new engine reads `customers` first,
// untimed, so that the timed call does not pay its connection.
async function explained(label: string, fn: (e: Engine) => Promise<unknown>) {
  const db = new URL(DB).pathname.slice(1),
    opts = {
      session_preload_libraries: 'auto_explain',
      'auto_explain.log_min_duration': '0',
      'auto_explain.log_analyze': 'on',
      'auto_explain.log_buffers': 'on',
      'auto_explain.log_nested_statements': 'off', // visible() runs per version: nested plans would swamp the call
    };
  for (const [k, x] of Object.entries(opts)) await sql(`alter database "${db}" set ${k} = '${x}'`);
  const e = make(DB, false);
  try {
    await e.get(head, 'customers', 'c1');
    const mark = (s: string) => sql(`do $$ begin raise log 'P10M ${s} ${label.replace(/'/g, '')}'; end $$`);
    await mark('begin');
    await io(label, () => fn(e));
    await mark('end');
  } finally {
    await e.close();
    for (const k of Object.keys(opts)) await sql(`alter database "${db}" reset ${k}`);
  }
}

// The uid of the table last created under `name` (its catalog row).
const tableUid = async (name: string) =>
  (
    await sql(
      `select uid from revisium.ver where tbl = '00000000-0000-0000-0000-000000000000' and id = $1 order by seq desc limit 1`,
      [name],
    )
  )[0].uid as string;

// Reads that a commit's unsealed versions may slow (limit: at most 2× slower).
async function sealReads(v: Project, tag: string) {
  const redByWeight = {
    where: { data: { path: 'specs.color', equals: 'red' } },
    orderBy: { data: { path: 'specs.weight', direction: 'desc' as const } },
    take: 100,
  };
  await reps(`get Head (${tag})`, 21, () => v.get(head, 't', id(rnd(N))));
  await reps(`list deep page 100 (${tag})`, 11, () =>
    v.list(head, 't', { after: id(Math.floor(N * 0.9)), limit: 100 }),
  );
  await reps(`query idx page 1 (${tag})`, 11, () => v.query(head, 't', redByWeight));
  await reps(`count all upTo 10000 (${tag})`, 5, () => v.count(head, 't', { upTo: 10_000 }));
}

// ---- measurement
const r1 = (x: number) => Math.round(x * 10) / 10;
function rec(op: string, xs: number[], extra: { rows?: number; note?: string; reps?: string } = {}) {
  const s = [...xs].sort((a, b) => a - b),
    median = s[s.length >> 1],
    p95 = s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)];
  const line = {
    mode: mode === 'migrate2' ? 'migrate' : mode,
    N,
    op,
    reps: s.length,
    median: r1(median),
    p95: r1(p95),
    min: r1(s[0]),
    max: r1(s.at(-1)!),
    ...(extra.rows
      ? {
          rows: extra.rows,
          rowsPerSec: Math.round(extra.rows / (median / 1000)),
        }
      : {}),
    ...(extra.note ? { note: extra.note } : {}),
    ...(s.length > 1 ? { samples: xs.map(r1) } : {}), // in the order they were taken
    load: r1(loadavg()[0]), // the host's 1-minute load average when the line is written (shared machine)
  };
  appendFileSync(OUT, JSON.stringify(line) + '\n');
  console.log(
    `${op}: median ${line.median} ms, p95 ${line.p95} ms (${s.length})${'rowsPerSec' in line ? `, ${line.rowsPerSec} rows/s` : ''}${extra.note ? ` [${extra.note}]` : ''}`,
  );
}
const time = async (fn: () => Promise<unknown>) => {
  const t = performance.now();
  await fn();
  return performance.now() - t;
};
// `before`: run before each rep, not timed (a settle).
async function reps(
  op: string,
  n: number,
  fn: (i: number) => Promise<unknown>,
  extra: Parameters<typeof rec>[2] = {},
  before?: () => Promise<unknown>,
) {
  const xs: number[] = [];
  let note = extra.note;
  for (let i = 0; i < n; i++) {
    await before?.();
    xs.push(
      await time(() =>
        fn(i).catch((e) => {
          note = `refused ${e.code ?? e.message}`;
        }),
      ),
    );
  }
  rec(op, xs, { ...extra, note });
}

async function load(p: Project, table: string, from: number, to: number, data = row, stopAt = Infinity) {
  for (let i = from; i < to; i += PUT_MAX) {
    await p.putMany(
      'main',
      table,
      Array.from({ length: Math.min(PUT_MAX, to - i) }, (_, k) => ({
        id: id(i + k),
        data: data(i + k),
      })),
    );
    if (performance.now() > stopAt) return i + PUT_MAX;
  }
  return to;
}
const changeRows = (p: Project, branch: string, count: number, k: number) =>
  putAll(
    p,
    branch,
    't',
    Array.from({ length: count }, () => rnd(N))
      .filter((x, i, a) => a.indexOf(x) === i)
      .map((i) => ({ id: id(i), data: row(i, k) })),
  );

// ---- modes
async function seed(v: Engine) {
  await v.createTable('main', 'customers', obj({ name: str, rate: num }));
  await v.putMany(
    'main',
    'customers',
    Array.from({ length: 100 }, (_, i) => ({
      id: `c${i}`,
      data: { name: `c${i}`, rate: i / 100 },
    })),
  );
  await settled(v, await v.createTable('main', 't', SCHEMA)); // its declared indexes built
  const t = performance.now(),
    stopAt = t + Number(process.env.SEED_STOP_MIN ?? 60) * 60_000, // a 10M-row run sets a longer bound
    loaded = Math.min(N, await load(v, 't', 0, N, row, stopAt));
  rec('seed putMany (chunks of 10k)', [performance.now() - t], {
    rows: loaded,
    note: loaded < N ? `stopped at ${process.env.SEED_STOP_MIN ?? 60} min: ${loaded} rows` : undefined,
  });
  rec(`commit of the seed Draft (${loaded} rows)`, [await time(() => v.commit('main'))]);
  await settle(`seal after the commit of ${loaded} rows`);
  for (let k = 1; k < 10; k++) {
    await changeRows(v, 'main', Math.max(10, loaded / 1000), k);
    await v.commit('main');
    await settle();
  }
  await sql('vacuum analyze');
}

async function reads(v: Engine) {
  const revs = (await v.revisions('main', { limit: 20 })).items,
    oldest = { rev: revs.at(-2)!.rev } as At; // the seed revision
  const R = 21,
    redByWeight = {
      where: { data: { path: 'specs.color', equals: 'red' } },
      orderBy: { data: { path: 'specs.weight', direction: 'desc' as const } },
      take: 100,
    };
  await reps('get Head', R, () => v.get(head, 't', id(rnd(N))));
  await reps('get Draft', R, () => v.get(draft, 't', id(rnd(N))));
  await reps('get at the seed revision', R, () => v.get(oldest, 't', id(rnd(N))));
  await reps('list first page 100 (Head)', R, () => v.list(head, 't', { limit: 100 }));
  await reps('list deep page 100 (after 90 %)', R, () =>
    v.list(head, 't', { after: id(Math.floor(N * 0.9)), limit: 100 }),
  );
  await reps('list deep page 100 at the seed revision', R, () =>
    v.list(oldest, 't', { after: id(Math.floor(N * 0.9)), limit: 100 }),
  );
  await reps('query idx: red, weight desc, page 1', R, () => v.query(head, 't', redByWeight));
  let after: string | undefined;
  for (let pg = 0; pg < 100; pg++) after = (await v.query(head, 't', { ...redByWeight, after })).items.at(-1)?.id; // page 101's cursor
  await reps('query idx: same, page 101 (after)', R, () => v.query(head, 't', { ...redByWeight, after }));
  await reps('query idx: same at the seed revision', R, () => v.query(oldest, 't', redByWeight));
  await reps('query idx: score < 1000 (1 %), score asc', R, () =>
    v.query(head, 't', {
      where: { data: { path: 'score', lt: 1000 } },
      orderBy: { data: { path: 'score' } },
      take: 100,
    }),
  );
  if (CORE) return;
  await reps('query no index: name equals (refused above scanLimit)', 5, () =>
    v.query(head, 't', { where: { data: { path: 'name', equals: 'x' } } }),
  );
  await reps('count red (25 %)', HEAVY, () =>
    v.count(head, 't', {
      where: { data: { path: 'specs.color', equals: 'red' } },
    }),
  );
  await reps('count all', HEAVY, () => v.count(head, 't'));
  await reps('count all upTo 10000', 5, () => v.count(head, 't', { upTo: 10_000 }));
  await reps('count red upTo 10000', 5, () =>
    v.count(head, 't', {
      where: { data: { path: 'specs.color', equals: 'red' } },
      upTo: 10_000,
    }),
  );
  await reps('search 0.1 % word', R, () => v.search(head, 'r421', { tables: ['t'] }));
  await reps('search 1 % word', 5, () => v.search(head, 'm42', { tables: ['t'] }));
  await reps('search 12.5 % word', 5, () => v.search(head, 'alpha', { tables: ['t'] }));
  await historyReads(
    v,
    revs.map((r) => r.rev),
  );
}

// History and compare reads; revs newest first. Used by reads (10 revisions) and history (1,000 more).
async function historyReads(v: Project, revs: string[]) {
  const R = 11,
    hot = id(Math.floor(N / 2)),
    first = { rev: revs.at(-2)! },
    last = { rev: revs[0] },
    prev = { rev: revs[1] };
  await reps('row history first page 50', R, () => v.history(draft, 't', { id: hot, limit: 50 }));
  await reps('row history with fields, page 50', R, () => v.history(draft, 't', { id: hot, limit: 50, fields: true }));
  await reps('table history page 50 with row counts', HEAVY, () =>
    v.history(draft, 't', { rowCounts: true, limit: 50 }),
  );
  await reps('revisions page 50', R, () => v.revisions('main', { limit: 50 }));
  await reps('diff of two adjacent revisions', 5, () => v.diff(prev, last));
  await reps('compare of two adjacent revisions, page 1', 5, () => v.compare(prev, last));
  await reps(`diff seed revision -> Head (${revs.length} revisions)`, Math.min(3, HEAVY), () => v.diff(first, last));
  await reps(`compare seed revision -> Head, page 1`, 3, () => v.compare(first, last));
}

async function writes(v: Engine) {
  const R = 50,
    puts = Array.from({ length: R }, () => rnd(N));
  await reps('put existing row', R, (i) => v.put('main', 't', id(puts[i]), row(puts[i], 7)));
  await reps('put new row', R, (i) => v.put('main', 't', `new${process.pid}_${i}`, row(i, 1))); // new in every run on RUN_ON
  await reps('commit small (≈110 changes)', 1, () => v.commit('main'));
  await settle();
  if (CORE) {
    const cs: number[] = [];
    for (let i = 0; i < 5; i++) {
      await changeRows(v, 'main', 10, 3 + i);
      cs.push(await time(() => v.commit('main')));
      await settle();
    }
    rec('commit of 10 changes', cs);
    return;
  }
  const xs: number[] = [];
  for (let i = 0; i < 30; i++) {
    const x = rnd(N),
      r = await v.get(draft, 't', id(x));
    xs.push(await time(() => v.put('main', 't', id(x), row(x, 9), { expect: r!.version })));
  }
  rec('put with expect', xs);
  await reps('patch single', R, () => v.patch('main', 't', id(rnd(N)), [{ op: 'replace', path: '/qty', value: 3 }]));
  await reps('putMany 1000 existing rows', 5, () => changeRows(v, 'main', 1000, 11), { rows: 1000 });
  const ids = (k: number, from: number) => Array.from({ length: k }, (_, i) => id((from + i * 7) % N));
  await reps(
    'patchMany 500 ids (in call)',
    10,
    (i) => v.patchMany('main', 't', { ids: ids(500, i * 3500) }, [{ op: 'replace', path: '/qty', value: 5 + i }]),
    { rows: 500 },
  );
  await reps(
    'patchMany 501 ids (job)',
    3,
    (i) => v.patchMany('main', 't', { ids: ids(501, i * 3600 + 1) }, [{ op: 'replace', path: '/qty', value: 4 }]),
    { rows: 501 },
  );
  await jobTotals('patchMany 501 ids');
  const jobsBefore = Number((await sql(`select count(*) n from revisium.job where kind <> 'seal'`))[0].n);
  await reps(
    'patchMany where score < 1000 (1 %)',
    3,
    (i) =>
      v.patchMany('main', 't', { where: { data: { path: 'score', lt: 1000 } } }, [
        { op: 'replace', path: '/qty', value: 20 + i },
      ]),
    { rows: N / 100 },
  );
  const jobsAfter = Number((await sql(`select count(*) n from revisium.job where kind <> 'seal'`))[0].n);
  rec('patchMany where score < 1000: path', [0], {
    note: `${jobsAfter - jobsBefore} jobs for 3 calls (0 = inline)`,
  });
  await reps('Draft stamp (draft()) after those writes', 11, () => v.draft('main'));
  const commits: number[] = [];
  for (let i = 0; i < 5; i++) {
    await changeRows(v, 'main', 10, 20 + i);
    commits.push(await time(() => v.commit('main')));
    await settle();
  }
  rec('commit of 10 changes', commits);
  await reps('Draft stamp, Draft of 0 changes', 11, () => v.draft('main'));
  const reverts: number[] = [];
  for (let i = 0; i < 5; i++) {
    await changeRows(v, 'main', 10, 30 + i);
    reverts.push(await time(() => v.revert('main')));
  }
  rec('revert of 10 changes', reverts);
  // Partial: a Draft of 1,000 changed rows; commit 10 of them, revert 10 of them (topped up each time).
  const pool: number[] = [];
  const topUp = async (k: number, n: number) => {
    const xs = Array.from({ length: n }, () => rnd(N)).filter((x, i, a) => !pool.includes(x) && a.indexOf(x) === i);
    await v.putMany(
      'main',
      't',
      xs.map((x) => ({ id: id(x), data: row(x, k) })),
    );
    pool.push(...xs);
  };
  await topUp(40, 1000);
  const settled = async (fn: () => Promise<unknown>) => {
    const t = await time(fn);
    await settle();
    return t;
  };
  const pc: number[] = [],
    pf: number[] = [];
  for (let i = 0; i < 5; i++) {
    const s = pool.splice(0, 10);
    pc.push(await settled(() => v.commit('main', { select: s.map((x) => ({ table: 't', id: id(x) })) })));
    await topUp(41 + i, 10);
  }
  rec('partial commit of 10 rows (Draft ~1000)', pc);
  for (let i = 0; i < 5; i++) {
    const s = pool.splice(0, 10);
    pf.push(
      await settled(() =>
        v.commit('main', {
          select: s.map((x) => ({
            table: 't',
            id: id(x),
            path: ['specs', 'weight'],
          })),
        }),
      ),
    );
    await topUp(46 + i, 10);
  }
  rec('partial commit of 10 fields (Draft ~1000)', pf);
  // Each rep after the seals have settled (as the partial commits above): the reps never meet a seal still running.
  await reps(
    'partial revert of 10 rows (Draft ~1000)',
    5,
    async (i) => {
      const s = pool.splice(0, 10);
      await v.revert('main', {
        select: s.map((x) => ({ table: 't', id: id(x) })),
      });
      await topUp(51 + i, 10);
    },
    {},
    () => settle(),
  );
  await v.revert('main');
  // A big Draft: min(100k, N) rows changed by putMany; commit it, then again and revert it.
  const B = Math.min(100_000, N),
    big = (k: number) => load(v, 't', 0, B, (i) => row(i, k));
  rec(`putMany ${B} existing rows (Draft)`, [await time(() => big(60))], {
    rows: B,
  });
  await reps(`Draft stamp, Draft of ${B} changes`, 11, () => v.draft('main'));
  rec(`commit of a ${B}-row Draft`, [await time(() => v.commit('main'))]);
  await settle(`seal after the commit of a ${B}-row Draft`);
  await big(61);
  await io(`revert of a ${B}-row Draft (no job)`, () => v.revert('main'));
  // draft() after K single-put transactions (TOUCHES=K, 20 writers on their own engines).
  const K = Number(process.env.TOUCHES ?? 0);
  if (K) {
    const ws = Array.from({ length: 2 }, () => make(DB, false));
    let n = 0;
    const t = performance.now();
    await Promise.all(
      Array.from({ length: 20 }, async (_, w) => {
        while (n < K) {
          const x = rnd(N);
          n++;
          await ws[w % 2].put('main', 't', id(x), row(x, 80 + w));
        }
      }),
    );
    rec(`${K} single puts by 20 writers`, [performance.now() - t], { rows: K });
    await Promise.all(ws.map((e) => e.close()));
    rec('touch rows of the Draft', [0], {
      note: JSON.stringify((await sql(`select count(*) n, sum(k) k from revisium.touch`))[0]),
    });
    await reps(`Draft stamp after ${K} single puts`, 11, () => v.draft('main'));
  }
}

async function migrate(v: Engine) {
  await io('migrate add field (job, wait)', () =>
    v.migrate('main', [{ op: 'add', table: 't', path: ['extra'], schema: str, default: '' }]),
  );
  await jobTotals('migrate add');
  await afterJob('commit after the add', () => v.commit('main'));
  const ended = performance.now();
  if (process.env.SEALREADS) await sealReads(v, 'before the seal');
  await settle(`seal after the commit of the add (${N} rows)`, ended);
  // The first reads after a big seal (dead index entries or a cold heap), then the same again.
  const t = await tableUid('t'),
    dead = async () =>
      JSON.stringify(
        (
          await sql(
            `select n_live_tup, n_dead_tup, last_autovacuum, autovacuum_count from pg_stat_user_tables where relid = 'revisium.ver'::regclass`,
          )
        )[0],
      );
  rec('after the seal: ver after the seal of the add', [0], { note: await dead() });
  const firstCount = (label: string) =>
    process.env.AUTOVACUUM_WAIT
      ? explained(label, (e) => e.count(head, 't', { upTo: 10_000 }))
      : io(label, () => v.count(head, 't', { upTo: 10_000 }));
  await firstCount('after the seal: first count all upTo 10000 after the seal');
  await sampleExplain('after the seal: first estimate sample (5,000 by uid)', t);
  await io('after the seal: second count all upTo 10000', () => v.count(head, 't', { upTo: 10_000 }));
  await sampleExplain('after the seal: second estimate sample', t);
  if (process.env.AUTOVACUUM_WAIT) await vacuumed(v, t, ended);
  if (process.env.SEALREADS) await sealReads(v, 'after the seal');
  await io('migrate rename name -> title (job, wait)', () =>
    v.migrate('main', [{ op: 'move', table: 't', path: ['name'], to: ['title'] }]),
  );
  await jobTotals('migrate rename');
  await reps('compare Head -> Draft after the rename, page 1', 3, () => v.compare(head, draft));
  const page = await v.compare(head, draft);
  rec('compare after the rename, page 1: shape', [0], {
    note: `${page.items.length} entries, next ${page.next ? 'present' : 'absent'}`,
  });
  await reps('compare after the rename, table t page 1', 1, () => v.compare(head, draft, { tables: ['t'] }));
  if (!process.env.NODIFF) await reps('diff Head -> Draft after the rename', 1, () => v.diff(head, draft));
  const dec = deciles(),
    t0 = performance.now();
  await io('full revert after the rename (revert job, wait)', () => v.revert('main'));
  rec('full revert after the rename: deciles', [0], {
    note: await dec(performance.now() - t0),
  });
  if (process.env.NOCAST) return;
  await io('migrate cast qty -> string (job, wait)', () =>
    v.migrate('main', [{ op: 'cast', table: 't', path: ['qty'], to: 'string' }]),
  );
  await afterJob('commit after the cast', () => v.commit('main'));
  await settle(`seal after the commit of the cast (${N} rows)`);
}

// The rest of `migrate` on a database left with the rename in its Draft (the run stopped in the compare reps): one compare,
// the full revert, the cast and its commit.
async function migrate2(v: Engine) {
  await reps('compare Head -> Draft after the rename, page 1', 1, () => v.compare(head, draft));
  rec('full revert after the rename (revert job, wait)', [await time(() => v.revert('main'))], { rows: N });
  rec(
    'migrate cast qty -> string (job, wait)',
    [await time(() => v.migrate('main', [{ op: 'cast', table: 't', path: ['qty'], to: 'string' }]))],
    { rows: N },
  );
  rec('commit after the cast', [await time(() => v.commit('main'))]);
}

async function merge(v: Engine) {
  let fork = 0;
  const run = async (k: number, both: number) => {
    const name = `f${++fork}`,
      step = Math.floor(N / k);
    await v.fork(name, { branch: 'main', at: 'head' });
    await putAll(
      v,
      name,
      't',
      Array.from({ length: k }, (_, i) => ({
        id: id(i * step + fork),
        data: row(i * step + fork, 100 + fork),
      })),
    );
    await v.commit(name);
    if (both)
      await v.putMany(
        'main',
        't',
        Array.from({ length: both }, (_, i) => ({
          id: id(i * step + fork),
          data: { ...row(i * step + fork), qty: 99 },
        })),
      );
    const t = performance.now();
    await v.merge('main', { branch: name, at: 'head' }, both ? { resolve: [{ table: 't', take: 'theirs' }] } : {});
    const took = performance.now() - t;
    await v.revert('main');
    return took;
  };
  for (const [k, both, n] of [
    [10, 0, 5],
    [1000, 0, 5],
    [1000, 100, 3],
    [Math.min(10_000, N), 0, 3],
  ]) {
    const xs: number[] = [];
    for (let i = 0; i < n; i++) xs.push(await run(k, both));
    rec(`merge of ${k} changed rows${both ? ` (${both} conflicting, resolved theirs)` : ''}`, xs, { rows: k });
  }
  await reps('fork from Head', 5, (i) => v.fork(`x${i}`, { branch: 'main', at: 'head' }));
}

async function porting(v: Engine) {
  mkdirSync(TMP, { recursive: true });
  const dir = (n: string) => (rmSync(`${TMP}/${n}`, { recursive: true, force: true }), `${TMP}/${n}`);
  const a = dir('a'),
    b = dir('b');
  let digest = '';
  rec('export Head', [await time(async () => (digest = await v.export(head, a)))], { rows: N });
  await v.createProject('imp');
  const imp = await v.project('imp');
  rec('import into an empty project (job, wait)', [await time(() => imp.import('main', a, digest))], { rows: N });
  await afterJob('commit of the import', () => imp.commit('main'));
  await settle(`seal after the commit of the import (${N} rows)`);
  await v.patchMany('main', 't', { where: { data: { path: 'score', lt: 1000 } } }, [
    { op: 'replace', path: '/qty', value: 77 },
  ]);
  await v.commit('main');
  await settle();
  const d2 = await v.export(head, b);
  await io('apply a 1 % release (job, wait)', () => imp.apply('main', b, d2));
  await jobTotals('apply');
  await afterJob('commit after the apply', () => imp.commit('main'));
  rmSync(TMP, { recursive: true, force: true });
}

async function history(v: Engine) {
  const R = Number(a2 || 1000),
    hot = Math.floor(N / 2),
    commits: number[] = [];
  for (let k = 0; k < R; k++) {
    await v.putMany(
      'main',
      't',
      [hot, ...Array.from({ length: 9 }, () => rnd(N))]
        .filter((x, i, a) => a.indexOf(x) === i)
        .map((x) => ({ id: id(x), data: row(x, 200 + k) })),
    );
    commits.push(await time(() => v.commit('main')));
    await settle();
  }
  rec(`commit of 10 rows, first 50 of ${R}`, commits.slice(0, 50));
  rec(`commit of 10 rows, last 50 of ${R}`, commits.slice(-50));
  const revs: string[] = [];
  for (let after: string | undefined; ;) {
    const page = (await v.revisions('main', { after, limit: 500 })).items;
    if (!page.length) break;
    revs.push(...page.map((r) => r.rev));
    after = page.at(-1)!.rev;
  }
  const old = { rev: revs.at(-2)! };
  await reps('get at the seed revision', 21, () => v.get(old, 't', id(rnd(N))));
  await reps('list deep page 100 at the seed revision', 21, () =>
    v.list(old, 't', { after: id(Math.floor(N * 0.9)), limit: 100 }),
  );
  await reps('query idx at the seed revision', 21, () =>
    v.query(old, 't', {
      where: { data: { path: 'specs.color', equals: 'red' } },
      orderBy: { data: { path: 'specs.weight', direction: 'desc' } },
      take: 100,
    }),
  );
  await reps(
    'row history page of 50 after 900 entries',
    11,
    async () => {
      const all = (await v.history(draft, 't', { id: id(hot), limit: 1000 })).items;
      return v.history(draft, 't', {
        id: id(hot),
        limit: 50,
        after: all[Math.min(899, all.length - 2)].rev!,
      });
    },
    { note: 'includes the 1000-entry read for the cursor' },
  );
  await historyReads(v, revs);
  await io(`retention squash keepLast 10 of ${revs.length} revisions (job, wait)`, () =>
    v.squash('main', { policy: { keepLast: 10 } }),
  );
  await settle();
  rec('squash: retain job', [0], {
    note: JSON.stringify(
      await sql(
        `select kind, scanned, applied, total, extract(epoch from now() - started)::int s from revisium.job where kind = 'squash' order by id desc limit 2`,
      ),
    ),
  });
  // 100 more commits of 10 rows, then a second squash: ≤ 2 s, scanned < 5,000.
  for (let k = 0; k < 100; k++) {
    await changeRows(v, 'main', 10, 2000 + k);
    await v.commit('main');
    await settle();
  }
  await io('second squash keepLast 10 after 100 more commits (job, wait)', () =>
    v.squash('main', { policy: { keepLast: 10 } }),
  );
  await settle();
  rec('second squash: retain job', [0], {
    note: JSON.stringify(
      await sql(`select scanned, applied, total from revisium.job where kind = 'squash' order by id desc limit 1`),
    ),
  });
  await reps('revisions page 50 after squash', 11, () => v.revisions('main', { limit: 50 }));
}

async function projects(v: Engine) {
  const P = N,
    made: number[] = [];
  for (let i = 0; i < P; i++) {
    const t = performance.now();
    await v.createProject(`p${String(i).padStart(4, '0')}`, {
      tables: { t: SMALL },
    });
    const p = await v.project(`p${String(i).padStart(4, '0')}`);
    await p.putMany(
      'main',
      't',
      Array.from({ length: 1000 }, (_, k) => ({
        id: id(k),
        data: { name: `n${k}`, score: k },
      })),
    );
    await p.commit('main');
    made.push(performance.now() - t);
  }
  rec('create project + 1000 rows + commit, first 20', made.slice(0, 20));
  rec('create project + 1000 rows + commit, last 20', made.slice(-20));
  const name = `p${String(P - 1).padStart(4, '0')}`,
    p = await v.project(name),
    R = 21;
  await reps('projects() list', R, () => v.projects());
  await reps('project(name) handle', R, () => v.project(name));
  await reps('branches()', R, () => p.branches());
  await reps('tables(Head)', R, () => p.tables(head));
  await reps('get in the last project', R, () => p.get(head, 't', id(rnd(1000))));
  await reps('list first page in the last project', R, () => p.list(head, 't', { limit: 100 }));
  await reps('put in the last project', R, (i) => p.put('main', 't', id(i), { name: 'x', score: i }));
  await reps('commit of 21 puts', 1, () => p.commit('main'));
  await reps('createTable in the last project', 5, (i) => p.createTable('main', `extra${i}`, SMALL));
  await p.commit('main');
  const xs: number[] = [];
  for (let i = 0; i < 5; i++) {
    await p.fork(`f${i}`, head);
    await p.putMany(
      `f${i}`,
      't',
      Array.from({ length: 100 }, (_, k) => ({
        id: id(k * 10 + i),
        data: { name: `f${i}`, score: -k },
      })),
    );
    await p.commit(`f${i}`);
    xs.push(await time(() => p.merge('main', { branch: `f${i}`, at: 'head' })));
    await p.revert('main');
  }
  rec('merge of 100 rows in the last project', xs, { rows: 100 });
  rec('unfinished jobs after the projects', [0], {
    note: JSON.stringify(
      await sql(
        `select kind, state, count(*) from revisium.job where state not in ('done', 'failed', 'cancelled') group by 1, 2`,
      ),
    ),
  });
  const rv: number[] = [];
  for (let i = 0; i < 3; i++) {
    await p.putMany(
      'main',
      't',
      Array.from({ length: 1000 }, (_, k) => ({
        id: id(k),
        data: { name: `v${i}`, score: k },
      })),
    );
    rv.push(await time(() => p.revert('main')));
  }
  rec('plain revert of a 1000-row Draft in the last project', rv, {
    rows: 1000,
  });
  await sampleExplain("estimate sample of the last project's 1000-row table", await tableUid('t'));
  await sampleExplain('estimate sample of that table again (warm)', await tableUid('t'));
  await reps('createProject (empty)', 5, (i) => v.createProject(`zz${i}`));
}

// W writers, each its own rows (i % W = w), single puts for `ms`; engines of 10 connections each.
type Handle = {
  p: Project;
  branch: string;
  table: string;
  n: number;
  small?: boolean;
};
async function writersRun(handles: Handle[], ms: number) {
  const W = handles.length,
    lat: number[] = [],
    stop = Date.now() + ms;
  let errors = 0;
  await Promise.all(
    handles.map(async ({ p, branch, table, n, small }, w) => {
      for (let k = 0; Date.now() < stop; k++) {
        const x = (rnd(Math.floor(n / W)) * W + w) % n,
          t = performance.now();
        await p.put(branch, table, id(x), small ? { name: `w${k}`, score: k } : row(x, k)).catch(() => errors++);
        lat.push(performance.now() - t);
      }
    }),
  );
  return { lat, errors, perSec: Math.round(lat.length / (ms / 1000)) };
}
async function writers() {
  const W = Number(a2),
    kind = a3 || 'branch',
    engines = Array.from({ length: Math.ceil(W / 10) }, () => make(DB, false)),
    v = engines[0];
  try {
    let handles: Handle[] = [];
    if (kind === 'branch')
      handles = Array.from({ length: W }, (_, w) => ({
        p: engines[w % engines.length],
        branch: 'main',
        table: 't',
        n: N,
      }));
    if (kind === 'branches') {
      for (let w = 0; w < W; w++) await v.fork(`w${w}`, head);
      handles = Array.from({ length: W }, (_, w) => ({
        p: engines[w % engines.length],
        branch: `w${w}`,
        table: 't',
        n: N,
      }));
    }
    if (kind === 'projects') {
      for (let w = 0; w < W; w++) {
        await v.createProject(`w${w}`, { tables: { t: SMALL } });
        const p = await v.project(`w${w}`);
        for (let i = 0; i < 10_000; i += PUT_MAX)
          await p.putMany(
            'main',
            't',
            Array.from({ length: PUT_MAX }, (_, k) => ({
              id: id(i + k),
              data: { name: 'x', score: k },
            })),
          );
        await p.commit('main');
      }
      handles = await Promise.all(
        Array.from({ length: W }, async (_, w) => ({
          p: await engines[w % engines.length].project(`w${w}`),
          branch: 'main',
          table: 't',
          n: 10_000,
          small: true,
        })),
      );
    }
    const waits = sample(),
      res = await writersRun(handles, 10_000),
      w = await waits.stop();
    rec(`${W} writers, ${kind}: put latency`, res.lat, {
      note: `${res.perSec} puts/s, ${res.errors} errors${kind === 'projects' ? ', own tables of 10k rows (2 fields)' : ''}; waits ${w}`,
    });
  } finally {
    await Promise.all(engines.map((e) => e.close()));
  }
}

async function index(v: Engine) {
  const w = make(DB, false),
    handles = Array.from({ length: 10 }, () => ({
      p: w as Project,
      branch: 'main',
      table: 't',
      n: N,
    }));
  try {
    const before = await writersRun(handles, 5000);
    rec('10 writers before the build: put latency', before.lat, {
      note: `${before.perSec} puts/s`,
    });
    let done = false,
      took = 0;
    const build = time(() => v.ensureIndex('t', ['name'])).then((ms) => {
      took = ms;
      done = true;
    });
    const lat: number[] = [];
    while (!done) {
      const r = await writersRun(handles, 1000);
      lat.push(...r.lat);
    }
    await build;
    rec('ensureIndex name (build)', [took], { rows: N });
    rec('10 writers during the build: put latency', lat, {
      note: `${Math.round(lat.length / (took / 1000))} puts/s`,
    });
  } finally {
    await w.close();
  }
}

// Seal time per commit size: K superseding rows changed and committed, then the wait until the seal is done.
async function seals(v: Engine) {
  for (const k of [10, 1000, 10_000, 100_000].filter((k) => k <= N)) {
    await load(v, 't', 0, k, (i) => row(i, 500 + k));
    rec(`commit of ${k} superseding rows`, [await time(() => v.commit('main'))]);
    await settle(`seal after the commit of ${k} superseding rows`);
  }
}

// One run of each worst item, for EXPLAIN (ANALYZE, BUFFERS) through auto_explain set on the database (on a copy).
async function probe(v: Engine) {
  const ops = (a2 || 'count,deep,partial,revert,patch501,where,compare').split(','),
    mark = (s: string) => console.log(`--- ${new Date().toISOString()} ${s}`);
  const run = async (op: string, fn: () => Promise<unknown>) => {
    mark(op);
    rec(`probe ${op}`, [await time(fn)]);
  };
  const redByWeight = {
    where: { data: { path: 'specs.color', equals: 'red' } },
    orderBy: { data: { path: 'specs.weight', direction: 'desc' as const } },
    take: 100,
  };
  if (ops.includes('count')) await run('count all', () => v.count(head, 't'));
  if (ops.includes('deep')) {
    let after: string | undefined;
    for (let pg = 0; pg < 100; pg++) after = (await v.query(head, 't', { ...redByWeight, after })).items.at(-1)?.id;
    await run('query page 101', () => v.query(head, 't', { ...redByWeight, after }));
  }
  if (ops.includes('partial')) {
    await changeRows(v, 'main', 1000, 70);
    const ids = (await v.diff(head, draft)).slice(0, 10).map((c: any) => ({ table: 't', id: c.id }));
    await run('partial commit of 10 rows (Draft ~1000)', () => v.commit('main', { select: ids }));
    await run('revert of ~990 rows', () => v.revert('main'));
  }
  if (ops.includes('revert')) {
    await load(v, 't', 0, 20_000, (i) => row(i, 71));
    await run('revert of a 20k-row Draft', () => v.revert('main'));
  }
  if (ops.includes('patch501'))
    await run('patchMany 501 ids (job)', () =>
      v.patchMany('main', 't', { ids: Array.from({ length: 501 }, (_, i) => id(i * 7)) }, [
        { op: 'replace', path: '/qty', value: 4 },
      ]),
    );
  if (ops.includes('where'))
    await run('patchMany where score < 1000 (1 %)', () =>
      v.patchMany('main', 't', { where: { data: { path: 'score', lt: 1000 } } }, [
        { op: 'replace', path: '/qty', value: 31 },
      ]),
    );
  if (ops.includes('where') || ops.includes('patch501')) await v.revert('main');
  // Before commitmig: its rows are written in the seed's shape.
  if (ops.includes('squash')) {
    for (let k = 0; k < 1000; k++) {
      await changeRows(v, 'main', 10, 300 + k);
      await v.commit('main');
    }
    await run('retention squash keepLast 10', () => v.squash('main', { policy: { keepLast: 10 } }));
  }
  if (ops.includes('commitmig')) {
    await run('migrate add', () =>
      v.migrate('main', [{ op: 'add', table: 't', path: ['extra'], schema: str, default: '' }]),
    );
    await run('commit after the add', () => v.commit('main'));
  }
  if (ops.includes('compare')) {
    await run('migrate rename', () => v.migrate('main', [{ op: 'move', table: 't', path: ['name'], to: ['title'] }]));
    await run('compare after the rename, page 1', () => v.compare(head, draft));
    await run('full revert after the rename', () => v.revert('main'));
  }
  if (ops.includes('apply')) await porting(v);
  mark('end');
}

// One call of each named read or write through a fresh engine with auto_explain (`explained`): the plans of its top-level
// statements land in the server log between `P10M` marks. Run on a copy when it names a write.
async function explain(v: Engine) {
  const redByWeight = {
    where: { data: { path: 'specs.color', equals: 'red' } },
    orderBy: { data: { path: 'specs.weight', direction: 'desc' as const } },
    take: 100,
  };
  const x = rnd(N),
    calls: Record<string, (e: Engine) => Promise<unknown>> = {
      get: (e) => e.get(head, 't', id(x)),
      list: (e) => e.list(head, 't', { limit: 100 }),
      deep: (e) => e.list(head, 't', { after: id(Math.floor(N * 0.9)), limit: 100 }),
      query: (e) => e.query(head, 't', redByWeight),
      score: (e) =>
        e.query(head, 't', {
          where: { data: { path: 'score', lt: 1000 } },
          orderBy: { data: { path: 'score' } },
          take: 100,
        }),
      upto: (e) => e.count(head, 't', { upTo: 10_000 }),
      search: (e) => e.search(head, 'r421', { tables: ['t'] }),
      tablehistory: (e) => e.history(draft, 't', { rowCounts: true, limit: 50 }),
      put: (e) => e.put('main', 't', id(x), row(x, 7)),
      putnew: (e) => e.put('main', 't', `new${process.pid}`, row(x, 1)),
      commit: (e) => e.commit('main'),
    };
  for (const op of a2.split(',')) await explained(`explain ${op}`, calls[op]);
  void v;
}

const MODES: Record<string, (v: Engine) => Promise<void>> = {
  seed,
  reads,
  writes,
  migrate,
  migrate2,
  merge,
  porting,
  history,
  projects,
  index,
  seals,
  probe,
  explain,
};
if (!MODES[mode] && mode !== 'writers')
  throw new Error(`unknown mode ${mode}: see the usage at the top of bench/scale.ts`);
// A mode that needs the seed makes it first when the server has none (a child process: `seed` owns its connections).
const NEEDS_SEED = mode !== 'seed' && mode !== 'projects' && !process.env.RUN_ON;
if (NEEDS_SEED && !(await databaseExists(SEED)))
  execFileSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), 'seed', String(N)], {
    stdio: 'inherit',
  });
if (mode === 'seed' || mode === 'projects') await copyDatabase('template0', DB);
else if (NEEDS_SEED && mode !== 'reads') await copyDatabase(SEED, DB);
const v = mode === 'writers' ? null : make(DB, mode !== 'reads');
if (mode === 'seed' || mode === 'projects') await v!.reset();
await side.connect();
try {
  const started = performance.now();
  if (mode === 'writers') await writers();
  else await MODES[mode](v!);
  console.log(
    `${mode} ${N} done in ${Math.round((performance.now() - started) / 1000)} s (database ${new URL(DB).pathname.slice(1)})`,
  );
} finally {
  await v?.close();
  await side.end();
}
