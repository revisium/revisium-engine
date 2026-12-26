// The one builder of indexes on row versions: declared entries (`x-indexes`), the indexes of reference fields
// and the `ensureIndex` wrapper. A spec gives its keys, its physical name (a hash of table uid and spec: the type is in it)
// and its DDL, always concurrently on a client outside any transaction, partial on the table uid. The registry `idx`
// holds every physical index by name. A key is a total, monotone image of the value: rows of every branch, revision
// and type share one index, and it never throws on any JSON.
import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import sql from 'sql-template-tag';
import { CATALOG, FOREVER } from '../../../versioning/versions/store/versions.ts';
import { SCHEMA, ident } from '../../../foundation/db/store/fragments.ts';
import type { Point, Q, Scope } from '../../../foundation/db/store.ts';
import { release, take, type Lease } from '../../../runtime/jobs/store/leases.ts';
import type { IndexInfo } from '../../../foundation/types/types.ts';

export type Key = { path: string; type: 'text' | 'number'; column?: string }; // path: 'a', 'a.b'; a set: 'a[]', 'a[].b'; column: a system field's
export type Spec = { kind: 'ordered' | 'set' | 'search'; fields: Key[]; mode?: 'values' }; // search: the wrapper's; mode values: an x-indexes entry's
// The entry `{ "kind": "search" }`: string and number values of the whole row, not its keys.
export const SEARCH: Spec = { kind: 'search', fields: [], mode: 'values' };
const WIDTH = 200; // characters of text in a key: with 3 fields and the id, an entry stays under the B-tree limit

const ptr = (path: string) => `'{${path.split('.')}}'`;
const md5 = (x: string) => createHash('md5').update(x).digest('hex');
// Text by its first WIDTH characters in code-point order (the library's jsonpath compares so); a number as float8, null
// for any other JSON there.
export const key = ({ path, type, column }: Key, v = 'v.') =>
  column
    ? `(left(${v}${column}, ${WIDTH}) collate "C")`
    : type === 'number'
      ? `(case when jsonb_typeof(${v}data #> ${ptr(path)}) = 'number' then (${v}data #>> ${ptr(path)})::float8 end)`
      : `(left(${v}data #>> ${ptr(path)}, ${WIDTH}) collate "C")`;
// The values a path through arrays reaches, as one jsonb array (a set index).
export const values = (path: string, v = 'v.') =>
  `jsonb_path_query_array(${v}data, '$.${path.replaceAll('[]', '[*]')}'::jsonpath)`;
// The library's default search (all of it, keys too), or the values only: one expression for the index and for search.
export const tsv = (s: Spec) =>
  `jsonb_to_tsvector('simple'::regconfig, ${s.fields.length ? `data #> ${ptr(s.fields[0].path)}::text[]` : 'data'}, '${s.mode ? '["string", "numeric"]' : '["all"]'}'::jsonb)`;
export const nameOf = (tbl: string, s: Spec) => `ix_${md5(tbl + JSON.stringify(s))}`;
const on = (tbl: string, s: Spec) =>
  `on ${SCHEMA}.ver ${
    s.kind === 'set'
      ? `using gin (${values(s.fields[0].path, '')} jsonb_path_ops)`
      : s.kind === 'search'
        ? `using gin (${tsv(s)})`
        : `(${s.fields.map((f) => key(f, '')).join(', ')}, id, coalesce(ended, ${FOREVER}))`
  } where tbl = '${tbl}'`;
// Statistics on what the planner compares: a partial index gives it none on its expressions (filled by the next analyze).
const stats = (s: Spec) => (s.kind === 'set' ? [] : s.kind === 'search' ? [tsv(s)] : s.fields.map((f) => key(f, '')));

// The registry, named with its schema (a builder works outside a transaction).
const IDX = ident(`${SCHEMA}.idx`),
  VER = ident(`${SCHEMA}.ver`);
// Index DDL is text (a named exception): DDL takes no parameters, and the index expressions are literal to match queries.

// Specs of table `tbl` registered (a new one not ready); returns the names of those not ready.
export async function register(q: Q, tbl: string, specs: Spec[]): Promise<string[]> {
  const named = specs.map((s) => [nameOf(tbl, s), JSON.stringify(s)]);
  const names = named.map((x) => x[0]),
    specJson = named.map((x) => x[1]);
  await q.query(sql`
    insert into idx (name, tbl, spec) select n, ${tbl}, s::jsonb from unnest(${names}::text[], ${specJson}::text[]) x(n, s)
    on conflict do nothing
  `);
  return (await q.query(sql`select name from idx where name = any(${names}) and not ready order by name`)).rows.map(
    (r) => r.name,
  );
}

// One physical index built (an invalid leftover of a killed build dropped first), its statistics, then ready. A builder
// holds the name's lease (leases.ts), so two builders of one name take turns and the second finds it ready. It is
// polled, never waited for in a statement: a waiting statement holds a snapshot, which the first builder's
// `create index concurrently` waits for (deadlock). On this client outside a transaction: every name carries its schema.
export const build = (c: pg.PoolClient, name: string, l: Lease) =>
  holding(c, name, l, async () => {
    const {
      rows: [r],
    } = await c.query(sql`select tbl, spec, ready from ${IDX} where name = ${name}`);
    const droppedOrBuilt = !r || r.ready; // dropped by a revert of its table meanwhile; built by another builder
    if (droppedOrBuilt) return;
    const valid = async () =>
      (await c.query(sql`select indisvalid as ok from pg_index where indexrelid = to_regclass(${`${SCHEMA}.${name}`})`))
        .rows[0]?.ok;
    if ((await valid()) === false) await c.query(`drop index concurrently ${SCHEMA}.${name}`);
    await c.query(`create index concurrently if not exists ${name} ${on(r.tbl, r.spec)}`);
    if (!(await valid())) throw new Error(`index ${name} was not built: the name is taken`);
    for (const x of stats(r.spec))
      await c.query(`create statistics if not exists ${SCHEMA}.st_${md5(x)} on (${x}) from ${SCHEMA}.ver`);
    await c.query(sql`update ${IDX} set ready = true where name = ${name}`);
  });
// `fn` holding the lease of index `name`: builders and a revert's drop of one name take turns (a drop during a build
// deadlocks with it).
async function holding(c: Q, name: string, l: Lease, fn: () => Promise<void>) {
  while (!(await take(c, `index:${name}`, l))) await new Promise((r) => setTimeout(r, 50));
  try {
    await fn();
  } finally {
    await release(c, `index:${name}`, l);
  }
}

// Names of the unready specs of table `tbl`; the state of each of `specs` (unregistered: building, until its save registers it).
export const unready = async (q: Q, tbl: string): Promise<string[]> =>
  (await q.query(sql`select name from ${IDX} where tbl = ${tbl} and not ready order by name`)).rows.map((r) => r.name);
export async function states(q: Q, tbl: string, specs: Spec[]): Promise<Pick<IndexInfo, 'state' | 'job'>[]> {
  const { rows } = await q.query(sql`
    select i.name, i.ready, i.job::text, j.state
    from idx i
    left join job j on j.id = i.job
    where i.name = any(${specs.map((s) => nameOf(tbl, s))})
  `);
  return specs
    .map((s) => rows.find((r) => r.name === nameOf(tbl, s)))
    .map((r) => ({
      state: r?.ready ? 'ready' : r?.state === 'failed' ? 'failed' : 'building',
      job: r?.job ?? undefined,
    }));
}

// Every table uid that ever had this name, on any branch of project `s`, with its newest schema and the branch that wrote it (the ensureIndex
// wrapper: the one lookup of a table name outside a read point).
export const tablesNamed = async (
  q: Q,
  s: Scope,
  name: string,
): Promise<{ uid: string; schema: any; branch: number; seq: string }[]> =>
  (
    await q.query(sql`
      select distinct on (uid) uid, data -> 'schema' as schema, branch, seq
      from ver
      where tbl = ${CATALOG} and id = ${name} and data is not null
        and branch in (select id from branch where project = ${s.project} and deleted is null)
      order by uid, seq desc
    `)
  ).rows;

// Purge (retention.ts) and revert: a physical index of one of these tables that no catalog version is left of
// (null: none), and its drop (after the purge step's or the revert's commit: concurrently).
export const orphan = async (q: Q, tables: string[]): Promise<string | null> =>
  (
    await q.query(sql`
      select i.name from ${IDX} i
      where i.tbl = any(${tables}::uuid[]) and not exists (select from ${VER} v where v.uid = i.tbl)
      limit 1
    `)
  ).rows[0]?.name ?? null;
export async function dropIndex(q: Q, name: string) {
  await q.query(`drop index concurrently if exists ${SCHEMA}.${name}`);
  await q.query(sql`delete from ${IDX} where name = ${name}`);
}

// A revert, whole or partial (features/draft): the tables written in the Draft before it; after it, the indexes of those
// that no version is left of (created in the Draft) dropped. Their index job, if it runs later, finds nothing to build.
export const draftTables = async (q: Q, p: Point): Promise<string[]> =>
  (await q.query(sql`select uid from ver where branch = ${p.branch} and seq = ${p.rev} and tbl = ${CATALOG}`)).rows.map(
    (r) => r.uid,
  );
export async function dropOrphans(db: pg.Pool, tables: string[]) {
  const c = await db.connect(), // outside a transaction: the drop is concurrent
    l = { holder: randomUUID(), ms: 60_000 };
  try {
    for (let ix = await orphan(c, tables); ix; ix = await orphan(c, tables))
      await holding(c, ix, l, () => dropIndex(c, ix));
  } finally {
    c.release();
  }
}

// A table's index specs given to its index job; whether one of them is unready with its job unfinished.
export const assignIndexJob = (q: Q, names: string[], job: string) =>
  q.query(sql`update idx set job = ${job} where name = any(${names})`);
// The unfinished jobs building specs of tables `uids`: a waited save's `pending`; what ensureIndex waits for.
export const building = async (q: Q, uids: string[]): Promise<string[]> =>
  (
    await q.query(sql`
      select distinct i.job::text from idx i
      join job j on j.id = i.job
      where i.tbl = any(${uids}::uuid[]) and not i.ready and j.state = 'new'
    `)
  ).rows.map((r) => r.job);
export async function built(q: Q, uids: string[]) {
  while ((await building(q, uids)).length) await new Promise((r) => setTimeout(r, 50));
}
