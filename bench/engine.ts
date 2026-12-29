// What the benches share: the assembled engine (base + the shipped plugins) on the bench database, the side connection
// string, the database's creation, and two probes. Not a test, not counted.
import pg from 'pg';
import create, {
  type Engine,
  audit,
  type Level,
  links,
  fieldRefs,
  tableRefs,
  formulas,
  files,
  system,
  type AuditAdmin,
  type FilesAdmin,
  type FilesApi,
  type LinksApi,
} from '@revisium/engine';

// DATABASE_URL: the bench database (made if missing; default `bench` on PG_URL, the server). SIDE_URL: the benches' own
// connections (reading the engine's tables, pg_stat_*); default DATABASE_URL. Set it apart when DATABASE_URL goes
// through a pooler.
export const DB =
  process.env.DATABASE_URL ?? `${process.env.PG_URL ?? 'postgres://postgres:engine@localhost:5480'}/bench`;
export const SIDE = process.env.SIDE_URL ?? DB;
export type Shipped = LinksApi & FilesApi;
// The root; with AUDIT, its `audit` member.
export type Bench = Engine<Shipped, FilesAdmin> & Partial<{ audit: AuditAdmin }>;
// AUDIT=changes|edits|admin: with the audit module at that level, every call by actor `bench`.
export function make(url = DB, worker = true, o: { scanLimit?: number } = {}): Bench {
  const AUDIT = process.env.AUDIT as Level | undefined;
  const e = create(url, [links, tableRefs, fieldRefs, formulas, files, system], {
    worker,
    ...o,
    ...(AUDIT && { audit: audit({ level: AUDIT }) }),
  });
  if (!AUDIT) return e;
  const { close, reset, init } = e;
  return Object.assign(e.with({ actor: { id: 'bench' } }), { close, reset, init });
}

// A connection string to another database of the same server (direct, not through a pooler).
export const urlOf = (name: string, url = SIDE) => Object.assign(new URL(url), { pathname: `/${name}` }).href;
const nameOf = (url: string) => new URL(url).pathname.slice(1);

// Runs `sql` on the server's `postgres` database (create / drop database cannot run inside the database itself).
async function onServer(sql: string) {
  const c = new pg.Client(urlOf('postgres'));
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}
export async function databaseExists(name: string) {
  const c = new pg.Client(urlOf('postgres'));
  await c.connect();
  try {
    return (await c.query('select from pg_database where datname = $1', [name])).rowCount === 1;
  } finally {
    await c.end();
  }
}
export async function ensureDatabase(url = DB) {
  await onServer(`create database "${nameOf(url)}"`).catch((e) => {
    if (e.code !== '42P04') throw e; // already there
  });
}
// The database of `url` made afresh as a copy of `from` (`create database … template`: nobody may be connected to `from`).
export async function copyDatabase(from: string, url = DB) {
  await onServer(`drop database if exists "${nameOf(url)}" with (force)`);
  await onServer(`create database "${nameOf(url)}" template "${from}"`);
}

// Until no job of `kind` is unfinished (30 s at most).
export async function idle(c: pg.ClientBase, kind = 'seal') {
  const busy = async () =>
    (await c.query(`select from revisium.job where kind = $1 and state not in ('done', 'failed', 'cancelled')`, [kind]))
      .rowCount;
  for (const until = Date.now() + 30_000; (await busy()) && Date.now() < until;)
    await new Promise((r) => setTimeout(r, 20));
}

// The `ended` invariant: no version ends above its branch's Head; once no seal is unfinished, a version's ended is the
// seq of the next version of its uid by the same branch up to Head (null when none). Returns [mismatches, versions].
export async function endedMismatches(url = SIDE): Promise<[number, number]> {
  const c = new pg.Client(url);
  await c.connect();
  await idle(c);
  const {
    rows: [r],
  } = await c.query(
    `select count(*) filter (where v.ended > b.head or (b.deleted is null and v.ended is distinct from (select min(n.seq)
       from revisium.ver n where n.uid = v.uid and n.branch = v.branch and n.seq > v.seq and n.seq <= b.head)))::int as bad,
       count(*)::int as n
     from revisium.ver v join revisium.branch b on b.id = v.branch`,
  );
  await c.end();
  return [r.bad, r.n];
}

// PROJECTS=n other projects in the database before a bench runs (each with table `t` in its Draft).
export async function others(v: Engine) {
  for (let i = 0; i < Number(process.env.PROJECTS ?? 0); i++)
    await v.createProject(`other${i}`, { tables: { t: { type: 'object' } } });
}

// putMany takes at most PUT_MAX rows a call (too_large above): putAll sends `rows` in calls of PUT_MAX, one after another.
export const PUT_MAX = 2_000;
export async function putAll<R>(
  h: { putMany(branch: string, table: string, rows: R[]): Promise<unknown> },
  branch: string,
  table: string,
  rows: R[],
) {
  for (let i = 0; i < rows.length; i += PUT_MAX) await h.putMany(branch, table, rows.slice(i, i + PUT_MAX));
}

// Waits for the jobs a call left in `pending` (index builds, recomputes), so that a timed read meets ready indexes.
export async function settle(v: Engine, r: unknown) {
  for (const job of (r as { pending?: string[] } | undefined)?.pending ?? []) await v.waitJob(job);
}

await ensureDatabase();
