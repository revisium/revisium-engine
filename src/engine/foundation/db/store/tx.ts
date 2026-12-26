// Transactions and the database's own state: the pool, a transaction (a request's deciding one, requests.ts), the
// engine's tables made if missing or anew, planner settings and statistics.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import sql, { raw } from 'sql-template-tag';
import { EngineError, type At } from '../../types/types.ts';
import { calls, claim, touched } from '../../../versioning/calls/store/requests.ts';
import type { Queue } from '../../../versioning/calls/facts.ts';
import { insertJob } from '../../../runtime/jobs/store/jobs.ts';
import { SETUP_LOCK, advisoryLock } from './locks.ts';
import { SCHEMA, ident, keyword, revNumber } from './fragments.ts';
import type { Point, Q, Scope, Stored } from '../store.ts';

// The catalog of a point is read once per transaction (store/tx.ts `transaction` opens a memo per client and drops it at the end) and
// shared by its catalog reads until the transaction writes a catalog row (putRows, moveRow, unpublish; a publish keeps the Draft's content).
export const catalogs = new WeakMap<Q, Map<string, Promise<Stored[]>>>();

// A branch name or a revision id as a point, inside project `s` only: another project's revision is not found, nor one of a
// deleted branch (a deleted project's branches are deleted too).
export async function point(q: Q, s: Scope, at: At): Promise<Point> {
  const { rows } =
    'rev' in at
      ? await q.query(sql`
          select r.branch, r.seq as rev
          from rev r
          join branch b on b.id = r.branch
          where r.seq = ${revNumber(at.rev)} and b.project = ${s.project} and b.deleted is null
        `)
      : await q.query(sql`
          select id as branch, ${ident(at.at === 'draft' ? 'draft' : 'head')} as rev
          from branch
          where project = ${s.project} and name = ${at.branch} and deleted is null
        `);
  if (!rows[0]) throw new EngineError('not_found', `no such revision: ${JSON.stringify(at)}`);
  return rows[0];
}

const DDL = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
// The storage format this engine reads and writes (schema.sql, table `format`, owner `engine`). A later engine that
// changes the tables raises it; a database of an earlier format is refused, not converted.
// 2: job kinds named by method; 3: error codes of failed jobs; 4: `format` by owner (plugin-owned storage); 5: the
// written form of refs (nothing beside $ref, declared slots); 6: never stamped (skipped); 7: `rev.message`; 8: files'
// holds leave the core for the files plugin's own tables; 9: links, table and field references and formulas written as
// kinds; 10: a job's `retry`.
export const FORMAT = 10;
export const ENGINE = 'engine';

// The engine's settings hold in each transaction (`set local`), never in a session: a transaction-mode pooler hands
// every transaction to any server session. A statement outside a transaction names its schema (store/indexes.ts).
const SETTINGS = sql`set local search_path = ${ident(SCHEMA)}; set local jit = off`;
// A transaction begun (`mode`: its isolation and access) with the settings: one round trip, no parameters (several statements).
const BEGIN = (mode = '') => sql`begin ${keyword(mode)}; ${SETTINGS}`;

// The engine's pool: a statement sent to the pool itself runs in a transaction of its own, with the settings.
export function pool(url: string): pg.Pool {
  const db = new pg.Pool({ connectionString: url });
  db.on('error', () => undefined).on('connect', (c) => c.on('error', () => undefined)); // a terminated backend fails the call that uses it, never the process
  return Object.assign(db, {
    query: (s: string | pg.QueryConfig, values?: unknown[]) => alone(db, s, values),
  }) as pg.Pool;
}
async function alone(db: pg.Pool, s: string | pg.QueryConfig, values?: unknown[]) {
  const c = await db.connect();
  try {
    await beginPlain(c);
    const out = await c.query(s, values);
    await commit(c);
    return out;
  } catch (e) {
    await rollback(c).catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

// A transaction; `mode` 'repeatable read read only' for reads: one snapshot, so a read never spans a job's switch.
// A write transaction may be a request's deciding one (requests.ts); a dry one is rolled back, its result returned.
export async function transaction<T>(db: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>, mode = '', dry = false) {
  const c = await db.connect();
  catalogs.set(c, new Map());
  try {
    const t = await begin(c, mode);
    const out = mode ? await fn(c) : await claim(c, () => fn(c));
    if (!mode) await touched(c).then(() => recorded(c));
    const big = !mode && (await t.big());
    await (dry ? rollback(c) : commit(c));
    if (big) await freshStatistics(db); // the first page read after a big write is planned on its rows
    return out;
  } catch (e) {
    await rollback(c);
    throw refusal(e as pg.DatabaseError) ?? e;
  } finally {
    catalogs.delete(c);
    c.release();
  }
}

// A refusal by the tables: a unique violation (a project or branch name taken; otherwise two writers of one new key at
// once: re-read and retry), a commit message above 2,048 bytes (the check of `rev.message`), a request id claimed for a
// purged project (an old handle's call).
function refusal(e: pg.DatabaseError) {
  if (e.code === '23503' && e.table === 'request') return new EngineError('not_found', 'no such project');
  const nameTaken = e.table === 'project' || e.table === 'branch';
  const longMessage = e.code === '23514' && e.table === 'rev';
  if (e.code === '23505') return new EngineError(nameTaken ? 'exists' : 'conflict', e.message);
  if (longMessage) return new EngineError('invalid_data', 'a commit message is at most 2,048 bytes');
}

// A read in one snapshot: a job's switch and sweep never show half.
export const SNAPSHOT = 'isolation level repeatable read read only';
// A read in one snapshot that may create pg_temp functions (compare replays migration steps: store/transform.ts).
export const SNAPSHOT_FNS = 'isolation level repeatable read';
// Reads at a point of project `s`, in one snapshot.
export const snapshot = <T>(db: pg.Pool, s: Scope, at: At, fn: (q: Q, p: Point) => Promise<T>) =>
  transaction(db, async (c) => fn(c, await point(c, s, at)), SNAPSHOT);

// `init`: its transaction waits for any other init.
export const setupLock = (q: Q) => advisoryLock(q, SETUP_LOCK, 0);
// The format stamps by owner (contract/storage.ts), null when the engine's tables are not there. A database in another
// engine format, or with some of the tables only, is refused: nothing is dropped or changed.
export async function stamps(q: Q): Promise<Map<string, number> | null> {
  const {
    rows: [has],
  } = await q.query(
    sql`select bool_or(tablename = 'ver') as tables, bool_or(tablename = 'format') as stamped from pg_tables where schemaname = ${SCHEMA}`,
  ); // a catalog read, not to_regclass: the lookup cache may not have seen the other init's tables yet
  if (!has.tables && !has.stamped) return null;
  const { rows } = has.stamped ? await q.query(sql`select to_jsonb(f) as f from format f`) : { rows: [] };
  const found = new Map<string, number>(rows.map(({ f }) => [f.owner ?? ENGINE, f.version])); // before 3: no owner column
  if (found.get(ENGINE) === FORMAT) return found;
  throw new EngineError(
    'unsupported',
    `the engine's tables in schema ${SCHEMA} are in storage format ${found.get(ENGINE) ?? 'unknown'}; this engine reads format ${FORMAT}`,
  );
}
// The engine's tables made and stamped with the format; `reset` (tests): its schema dropped first.
export async function createSchema(q: Q) {
  await q.query(sql`create schema if not exists ${ident(SCHEMA)}; ${raw(DDL)}`); // the engine's own DDL file
  await stamp(q, ENGINE, FORMAT);
}
// An owner's DDL or upgrade step (its own SQL text), and its stamp.
export const ownedStep = (q: Q, text: string) => q.query(text);
export const stamp = (q: Q, owner: string, version: number) =>
  q.query(
    sql`insert into format (owner, version) values (${owner}, ${version}) on conflict (owner) do update set version = excluded.version`,
  );
export const dropSchema = (q: Q) => q.query(sql`drop schema if exists ${ident(SCHEMA)} cascade`);

// Before the commit of a write transaction or of a job's step: its facts to the recorder (a call's also when none: the
// call itself may be the event; a job's step only with facts), with its upkeep steps queued there. A replay records nothing.
export async function recorded(q: Q, k = calls.getStore()) {
  const facts = k?.facts?.splice(0) ?? [];
  if (!k?.rec || k.replayed || (k.job && !facts.length)) return;
  const owner = k.rec.storage.name;
  const queue: Queue = (b, step) => insertJob(q, b, { kind: 'owner', key: `${owner}-${step}`, args: { owner, step } });
  await k.rec.record(q, k, facts, queue);
}

// On statistics older than a large load (autovacuum lags), a keyset scan sorts the whole id range of a table per chunk.
export async function freshStatistics(q: Q) {
  const {
    rows: [s],
  } = await q.query(
    sql`select n_mod_since_analyze > 0.1 * greatest(n_live_tup, 1000) as stale from pg_stat_user_tables where relid = 'ver'::regclass`,
  );
  if (s?.stale) await q.query(sql`analyze (skip_locked) ver`); // never behind an index build
}
// Versions of `ver` changed by this connection and not yet reported to the statistics (pg_stat_xact_* go on counting
// across the connection's transactions until a report, so a transaction subtracts the count it began with).
const WRITTEN = sql`select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::int as n from pg_stat_xact_user_tables where relid = to_regclass('ver')`; // none before init
// Begins a transaction; `big()`, before its commit: it changed more than 1,000 versions, so `freshStatistics` follows.
export async function begin(c: Q, mode = '') {
  const results = (await c.query(sql`${BEGIN(mode)}; ${WRITTEN}`)) as unknown as pg.QueryResult[];
  const start: number = results.at(-1)!.rows[0].n;
  return { big: async () => (await c.query(WRITTEN)).rows[0].n - start > 1000 };
}
// Transaction statements: a plain begin (an index step), commit, rollback, a replay group's savepoint (../jobs.ts): it
// returns the facts noted so far, its rollback drops those noted after it.
export const beginPlain = (q: Q) => q.query(BEGIN());
export const commit = (q: Q) => q.query(sql`commit`);
export const rollback = (q: Q) => q.query(sql`rollback`);
export const savepoint = async (q: Q) => (await q.query(sql`savepoint replay`), calls.getStore()?.facts?.length ?? 0);
export const releaseSavepoint = (q: Q) => q.query(sql`release savepoint replay`);
export const rollbackToSavepoint = (q: Q, mark: number) =>
  q.query(sql`rollback to savepoint replay`).then(() => calls.getStore()?.facts?.splice(mark));
