// The engine and the side connection a test file uses: DATABASE_URL (the lane's database, made if missing), SIDE_URL for
// the tests' own reads of the engine's tables (direct even when the engine goes through a pooler).
import pg from 'pg';
import create, {
  type Engine,
  links,
  fieldRefs,
  tableRefs,
  formulas,
  files,
  system,
  type FilesAdmin,
  type FilesApi,
  type LinksApi,
  type Recorder,
} from '@revisium/engine';
import { ratings, type Release } from './releases.ts';

export const DB = process.env.DATABASE_URL ?? 'postgres://postgres:engine@localhost:5480/t1_test';
export const SIDE = process.env.SIDE_URL ?? DB;
export const behindPooler = DB !== SIDE;
export const PLUGINS = [links, tableRefs, fieldRefs, formulas, files, system] as const;
export type Eng = Engine<LinksApi & FilesApi, FilesAdmin>;
// Timing bounds are multiplied by TIME_FACTOR (2 on the 2-vCPU CI runners).
export const SLACK = Number(process.env.TIME_FACTOR ?? 1);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(what: string, fn: () => Promise<unknown>, ms = 60_000) {
  for (const end = Date.now() + ms * SLACK; Date.now() < end; await sleep(10)) if (await fn()) return;
  throw new Error(`timed out waiting: ${what}`);
}
// release: the engine also runs the test plugin `ratings` of that release (harness/releases.ts).
export type EngineOptions = {
  worker?: boolean;
  lease?: number;
  scanLimit?: number;
  release?: Release;
  audit?: Recorder;
};

const engines = new Map<string, Promise<Eng>>();
const sides = new Map<string, pg.Pool>();

async function ensureDatabase(url: string): Promise<void> {
  const u = new URL(url);
  const name = u.pathname.slice(1);
  u.pathname = '/postgres';
  const c = new pg.Client(u.toString());
  await c.connect();
  const missing = !(await c.query('select from pg_database where datname = $1', [name])).rowCount;
  if (missing) await c.query(`create database "${name}"`).catch(() => undefined); // a lane racing us made it
  await c.end();
}

// One engine per database and options, initialised once per process.
export function engine(url = DB, o: EngineOptions = {}): Promise<Eng> {
  const key = `${url} ${JSON.stringify(o)}`;
  if (!engines.has(key))
    engines.set(
      key,
      (async () => {
        await ensureDatabase(url);
        const plugins = o.release ? [...PLUGINS, ratings(o.release)] : PLUGINS;
        const e: Eng = create(url, plugins, o);
        await e.init();
        return e;
      })(),
    );
  return engines.get(key)!;
}

export function side(url = SIDE): pg.Pool {
  if (!sides.has(url)) sides.set(url, new pg.Pool({ connectionString: url, options: '-c search_path=revisium' }));
  return sides.get(url)!;
}
export const q = async (text: string, values?: unknown[], url = SIDE) => (await side(url).query(text, values)).rows;

export async function closeAll(): Promise<void> {
  for (const e of engines.values()) await (await e).close();
  for (const s of sides.values()) await s.end();
  engines.clear();
  sides.clear();
}

// Every job of the database ended (a paused chain's drain: jobs of deleted branches too, which no listing shows).
export const idle = (url = DB) =>
  until(
    'every job ended',
    async () => !(await q(`select from job where state not in ('done', 'failed', 'cancelled')`, [], url)).length,
    120_000,
  );
