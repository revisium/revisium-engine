// Usage (from the repository root, or `pnpm test`):
//   pnpm exec tsx tools/test.ts [--only <job,…>] [--no-static] [--lanes N]
// The required checks, the same locally and in CI: the static gates (tsc, the module gate, the table gate of the base
// and of each owner of tables, fmt:check, lint, clean, codemap), the suite (test/: every *.test.ts file, the fixed
// random corpus one job per seed; src/: the unit tests beside the code) and the packed-package consumer check
// (bench/consumer.ts), each on a fresh database of its lane. Tests and benches import the package by its name and get
// the sources through the `@revisium/source` export condition (CONDITIONS), so the suite needs no build.
// Environment:
//   PG_URL          the server, without a database (default postgres://postgres:engine@localhost:5480, docker-compose.yml)
//   POOLER_URL      optional: the engine connects through it (PgBouncer, transaction mode); the tests' own side
//                   connections (SIDE_URL) and the database setup stay direct
//   TEST_DB_PREFIX  lane databases are <prefix>_l<n> (default `test`); TEST_LANES (default 4); TEST_LOGS (log folder)
//   TEST_TIMEOUT_S  per job (default 1200)
// A job fails on a non-zero exit, on its timeout, or on a failure line in its log. Exit 1 when any job failed.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TSX = join(ROOT, 'node_modules/.bin/tsx');
const TSC = join(ROOT, 'node_modules/.bin/tsc');
const DEPCRUISE = join(ROOT, 'node_modules/.bin/depcruise');
const CONDITIONS = '--conditions=@revisium/source';
// The longest files first, so that lanes finish together (measured on a local run; unknown files go after these).
const SLOW_FIRST = [
  'test/special/crash.test.ts',
  'test/special/indexes.test.ts',
  'test/special/races.test.ts',
  'test/chains/formulas.test.ts',
  'test/chains/packages.test.ts',
];
const FAILURE = /^FAIL|^fail |^FAILED|\b[1-9]\d* failed|terminated unexpectedly/m;

type Job = { name: string; cmd: string; args: string[]; env?: Record<string, string>; database: boolean };
type Outcome = { name: string; ok: boolean; seconds: number; why: string };

const options = parseArgs(process.argv.slice(2));
const PG_URL = process.env.PG_URL ?? 'postgres://postgres:engine@localhost:5480';
const POOLER_URL = process.env.POOLER_URL;
const PREFIX = process.env.TEST_DB_PREFIX ?? 'test';
const TIMEOUT_MS = Number(process.env.TEST_TIMEOUT_S ?? 1200) * 1000;
const LOGS = process.env.TEST_LOGS ?? mkdtempSync(join(tmpdir(), 'engine-test-'));

function parseArgs(argv: string[]) {
  const value = (flag: string) => {
    const i = argv.indexOf(flag);
    return i < 0 ? undefined : argv[i + 1];
  };
  return {
    only: value('--only')?.split(','),
    noStatic: argv.includes('--no-static'),
    lanes: Number(value('--lanes') ?? process.env.TEST_LANES ?? 4),
  };
}

// The table gate of the base and of each owner of tables: its store/ against every known table (tools/sql-gate.ts).
function sqlJobs(): Job[] {
  const plugins = readdirSync(join(ROOT, 'src/plugins'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => `src/plugins/${d.name}`)
    .concat('src/audit'); // the audit module, gated as a plugin is
  const schemas = ['src/engine', ...plugins].flatMap((d) =>
    readdirSync(join(ROOT, d), { recursive: true })
      .map(String)
      .filter((f) => f === 'store/schema.sql' || f.endsWith('/store/schema.sql'))
      .map((f) => `${d}/${f}`),
  );
  const gate = (dir: string) => ['tools/sql-gate.ts', dir, ...schemas];
  return [
    { name: 'sql', cmd: TSX, args: gate('src/engine'), database: false },
    ...plugins.map((p) => ({ name: `sql ${p.split('/').at(-1)}`, cmd: TSX, args: gate(p), database: false })),
  ];
}

function staticJobs(): Job[] {
  return [
    { name: 'tsc', cmd: TSC, args: ['-p', 'tsconfig.json'], database: false },
    // The module gate: .dependency-cruiser.cjs, past the known violations.
    { name: 'structure', cmd: DEPCRUISE, args: ['src', 'test', '--ignore-known'], database: false },
    ...sqlJobs(),
    { name: 'fmt:check', cmd: 'tools/style.sh', args: ['fmt:check'], database: false },
    { name: 'lint', cmd: 'tools/style.sh', args: ['lint'], database: false },
    { name: 'clean', cmd: 'tools/clean.sh', args: [], database: false },
    { name: 'codemap', cmd: 'tools/codemap.sh', args: [], database: false },
  ];
}

// The suite: node:test files, each in its own process; the seeds of the fixed random corpus as separate jobs.
function suiteJobs(): Job[] {
  const root = join(ROOT, 'test');
  const node = (file: string) => [CONDITIONS, '--import', 'tsx', '--test', '--test-force-exit', file];
  const files = readdirSync(root, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.test.ts') && !f.includes('failures/'));
  const seeds: [number, number][] = JSON.parse(readFileSync(join(root, 'random/seeds.json'), 'utf8')).seeds;
  const units = readdirSync(join(ROOT, 'src'), { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.test.ts'))
    .map((f): Job => ({ name: `src/${f}`, cmd: process.execPath, args: node(`src/${f}`), database: false }));
  return units.concat(
    files.flatMap((f): Job[] => {
      const path = relative(ROOT, join(root, f));
      if (f !== 'random/seeds.test.ts')
        return [{ name: `test/${f}`, cmd: process.execPath, args: node(path), database: true }];
      return seeds.map(([seed, n]) => ({
        name: `test/random seed ${seed}`,
        cmd: process.execPath,
        args: node(path),
        env: { RANDOM_SEEDS: `${seed}:${n}` },
        database: true,
      }));
    }),
  );
}

// Checks beside the suite: the packed package as a clean consumer installs, typechecks and runs it (bench/consumer.ts).
function toolJobs(): Job[] {
  return [{ name: 'consumer', cmd: TSX, args: [CONDITIONS, 'bench/consumer.ts'], database: true }];
}

function bySlowFirst(a: Job, b: Job): number {
  const rank = (j: Job) => {
    const i = SLOW_FIRST.indexOf(j.name);
    return i < 0 ? SLOW_FIRST.length : i;
  };
  return rank(a) - rank(b);
}

function selected(): Job[] {
  const jobs = [...(options.noStatic ? [] : staticJobs()), ...suiteJobs(), ...toolJobs()];
  const wanted = (j: Job) => !options.only || options.only.includes(j.name);
  return jobs.filter(wanted).sort(bySlowFirst);
}

async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client(`${PG_URL}/postgres`);
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

// The lane database and the ones tests derive from its name (<name>_a, <name>_b) are dropped.
async function dropDatabases(name: string): Promise<void> {
  await admin(async (c) => {
    const { rows } = await c.query('select datname from pg_database where datname = $1 or datname like $2', [
      name,
      `${name}\\_%`,
    ]);
    for (const r of rows) await c.query(`drop database if exists "${r.datname}" with (force)`);
  });
}

async function freshDatabase(name: string): Promise<void> {
  await dropDatabases(name);
  await admin((c) => c.query(`create database "${name}"`));
}

function laneEnv(lane: number): Record<string, string> {
  const database = `${PREFIX}_l${lane}`;
  const direct = `${PG_URL}/${database}`;
  const scratch = join(LOGS, `lane${lane}`);
  return {
    DATABASE_URL: POOLER_URL ? `${POOLER_URL}/${database}` : direct,
    SIDE_URL: direct,
    CONSUMER: join(scratch, 'consumer'),
    PACKAGES: join(scratch, 'packages'),
    BLACKBOX_TMP: scratch,
  };
}

function execute(
  job: Job,
  env: Record<string, string>,
  log: string,
): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((done) => {
    const child = spawn(job.cmd, job.args, {
      cwd: ROOT,
      env: { ...process.env, ...env, ...job.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // its own process group: a timeout kills tsx and the node under it (else the pipes stay open)
    });
    const out: Buffer[] = [];
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.stderr.on('data', (b: Buffer) => out.push(b));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, TIMEOUT_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      writeFileSync(log, Buffer.concat(out));
      done({ code, timedOut });
    });
  });
}

function verdict(code: number | null, timedOut: boolean, text: string): string {
  if (timedOut) return `timed out after ${TIMEOUT_MS / 1000} s`;
  if (code !== 0) return `exit ${code}: ${firstFailure(text)}`;
  if (FAILURE.test(text)) return `failure line: ${firstFailure(text)}`;
  return '';
}

function firstFailure(text: string): string {
  const lines = text.split('\n');
  const line = lines.find((l) => FAILURE.test(l)) ?? lines.findLast((l) => l.trim() !== '') ?? '';
  return line.slice(0, 200);
}

async function runJob(job: Job, lane: number): Promise<Outcome> {
  const started = Date.now();
  const env = laneEnv(lane);
  mkdirSync(env.BLACKBOX_TMP, { recursive: true });
  try {
    if (job.database) await freshDatabase(`${PREFIX}_l${lane}`);
  } catch (e) {
    return { name: job.name, ok: false, seconds: 0, why: `database setup: ${(e as Error).message}` };
  }
  const log = join(LOGS, `${job.name.replace(/[^\w.-]/g, '_')}.log`);
  const { code, timedOut } = await execute(job, env, log);
  const why = verdict(code, timedOut, readFileSync(log, 'utf8'));
  return { name: job.name, ok: why === '', seconds: (Date.now() - started) / 1000, why };
}

async function main(): Promise<void> {
  const started = Date.now();
  const queue = selected();
  const outcomes: Outcome[] = [];
  console.log(
    `engine test: ${queue.length} jobs, ${options.lanes} lanes, logs in ${LOGS}${POOLER_URL ? ', through the pooler' : ''}`,
  );
  const lane = async (n: number) => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const o = await runJob(job, n);
      outcomes.push(o);
      console.log(`${o.ok ? 'ok  ' : 'FAIL'} ${o.name} (${o.seconds.toFixed(1)} s)${o.ok ? '' : ` ${o.why}`}`);
    }
    await dropDatabases(`${PREFIX}_l${n}`);
  };
  await Promise.all(Array.from({ length: options.lanes }, (_, i) => lane(i + 1)));
  const failed = outcomes.filter((o) => !o.ok);
  const minutes = ((Date.now() - started) / 60_000).toFixed(1);
  console.log(`engine test: ${outcomes.length - failed.length}/${outcomes.length} ok in ${minutes} min`);
  if (failed.length) console.log(`failed: ${failed.map((o) => o.name).join(', ')}`);
  process.exitCode = failed.length ? 1 : 0;
}

await main();
