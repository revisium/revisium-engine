import sql, { type Sql } from 'sql-template-tag';
import type { IndexInfo } from '../../../foundation/types/index.ts';
import { SCHEMA, ident, type Q } from '../../../foundation/db/index.ts';
import { enqueue, fenced, holding, type Lease } from '../../../runtime/jobs/index.ts';
import { indexName } from '../ddl.ts';
import type { Spec } from '../entries.ts';

// Statements a builder or a drop runs outside a transaction name the table with its schema.
const IDX = ident(`${SCHEMA}.idx`);
const VER = ident(`${SCHEMA}.ver`);

export type Registered = { tbl: string; spec: Spec; ready: boolean };
export type IndexState = Pick<IndexInfo, 'state' | 'job'>;
type StateRow = { name: string; ready: boolean; job: string | null; state: string | null };

// The lease builders and drops of an index name take turns under.
export const indexLease = (name: string) => `index:${name}`;

const names = ({ rows }: { rows: { name: string }[] }) => rows.map((row) => row.name);

type Entry = { name: string; spec: string };

// Tables in a stable order for a transaction that registers several: two such transactions lock their entries in the
// same order, whatever names the tables have on their branches.
export const byUid = <T extends { uid: string }>(tables: T[]): T[] => [...tables].sort(uidOrder);

function uidOrder(a: { uid: string }, b: { uid: string }): number {
  if (a.uid === b.uid) {
    return 0;
  }
  return a.uid < b.uid ? -1 : 1;
}

// The branch row is locked in key-share mode first, as the job a registration may queue needs it: a merge that holds the
// row and waits for an entry then never waits for this transaction while it holds that entry.
export async function registerIndexes(q: Q, branch: number, uid: string, wanted: Spec[]): Promise<void> {
  const entries = wanted.map((spec) => ({ name: indexName(uid, spec), spec: JSON.stringify(spec) }));
  await q.query(sql`select from branch where id = ${branch} for key share`);
  const unready = (await lockedEntries(q, uid, entries)).filter((e) => !e.ready).map((e) => e.name);
  if (unready.length === 0) {
    return;
  }
  const job = await enqueue(q, branch, { kind: 'index', key: `index:${uid}`, tables: [uid], args: { tbl: uid } });
  await q.query(sql`update idx set job = ${job} where name = any(${unready})`);
}

// The entries, made where missing and locked until the transaction ends: a drop of an orphan entry locks it too, so it
// either sees this transaction's table version or has removed the entry, which is then made again, unready.
async function lockedEntries(q: Q, uid: string, entries: Entry[]): Promise<{ name: string; ready: boolean }[]> {
  await q.query(sql`
    insert into idx (name, tbl, spec)
    select n, ${uid}, s::jsonb
    from unnest(${entries.map((e) => e.name)}::text[], ${entries.map((e) => e.spec)}::text[]) x(n, s)
    on conflict do nothing
  `);
  const among = [...new Set(entries.map((e) => e.name))];
  const { rows } = await q.query(sql`select name, ready from idx where name = any(${among}) order by name for update`);
  if (rows.length < among.length) {
    return lockedEntries(q, uid, entries);
  }
  return rows;
}

// A spec not registered yet counts as building: the save that declares it registers it.
export async function indexStates(q: Q, tbl: string, specs: Spec[]): Promise<IndexState[]> {
  const among = specs.map((spec) => indexName(tbl, spec));
  const { rows } = await q.query<StateRow>(sql`
    select i.name, i.ready, i.job::text, j.state
    from idx i
    left join job j on j.id = i.job
    where i.name = any(${among})
  `);
  return among.map((name) => stateOf(rows.find((row) => row.name === name)));
}

function stateOf(row: StateRow | undefined): IndexState {
  if (row?.ready) {
    return { state: 'ready', job: row.job ?? undefined };
  }
  if (row?.state === 'failed') {
    return { state: 'failed', job: row.job ?? undefined };
  }
  return { state: 'building', job: row?.job ?? undefined };
}

export async function tablesWithReadyIndex(q: Q, uids: string[], spec: Spec): Promise<Set<string>> {
  const among = uids.map((uid) => indexName(uid, spec));
  const { rows } = await q.query(sql`select tbl::text from idx where name = any(${among}) and ready`);
  return new Set(rows.map((row) => row.tbl));
}

export async function unreadyOfTable(q: Q, tbl: string): Promise<string[]> {
  return names(await q.query(sql`select name from ${IDX} where tbl = ${tbl} and not ready order by name`));
}

export async function registered(q: Q, name: string): Promise<Registered | undefined> {
  const { rows } = await q.query(sql`select tbl, spec, ready from ${IDX} where name = ${name}`);
  return rows[0];
}

// Marked only while `lease` holds the name; false: it does not.
export async function markHeldReady(q: Q, name: string, lease: Lease): Promise<boolean> {
  const { rowCount } = await q.query(
    sql`update ${IDX} set ready = true where name = ${name} and ${holding(indexLease(name), lease)}`,
  );
  return !!rowCount;
}

// In a transaction, under the lease of the name: the entry locked, as a registration locks the entry it reuses, and the
// lease checked (else it is lost); then, only when no version of its table is left, the entry marked not ready (the
// drop's first step) or removed (its last). True: it was an orphan.
export const unmarkedIfOrphan = (q: Q, name: string, lease: Lease) =>
  ifOrphan(q, name, lease, sql`update ${IDX} as i set ready = false`);

export const removedIfOrphan = (q: Q, name: string, lease: Lease) =>
  ifOrphan(q, name, lease, sql`delete from ${IDX} as i`);

async function ifOrphan(q: Q, name: string, lease: Lease, write: Sql): Promise<boolean> {
  if (!(await q.query(sql`select from ${IDX} where name = ${name} for update`)).rowCount) {
    return false;
  }
  await fenced(q, indexLease(name), lease);
  const orphan = sql`i.name = ${name} and not exists (select from ${VER} v where v.uid = i.tbl)`;
  return !!(await q.query(sql`${write} where ${orphan}`)).rowCount;
}

export async function buildingJobs(q: Q, uids: string[]): Promise<string[]> {
  const { rows } = await q.query(sql`
    select distinct i.job::text
    from idx i
    join job j on j.id = i.job
    where i.tbl = any(${uids}::uuid[]) and not i.ready and j.state = 'new'
  `);
  return rows.map((row) => row.job);
}

export async function orphanIndex(q: Q, tables: string[]): Promise<string | null> {
  const { rows } = await q.query(sql`
    select i.name
    from ${IDX} i
    where i.tbl = any(${tables}::uuid[]) and not exists (select from ${VER} v where v.uid = i.tbl)
    limit 1
  `);
  return rows[0]?.name ?? null;
}
