import sql from 'sql-template-tag';
import type { IndexInfo } from '../../../foundation/types/index.ts';
import { SCHEMA, ident, type Q } from '../../../foundation/db/index.ts';
import { enqueue, holding, type Lease } from '../../../runtime/jobs/index.ts';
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

export async function registerIndexes(q: Q, branch: number, uid: string, wanted: Spec[]): Promise<void> {
  const entries = wanted.map((spec) => ({ name: indexName(uid, spec), spec: JSON.stringify(spec) }));
  await q.query(sql`
    insert into idx (name, tbl, spec)
    select n, ${uid}, s::jsonb
    from unnest(${entries.map((e) => e.name)}::text[], ${entries.map((e) => e.spec)}::text[]) x(n, s)
    on conflict do nothing
  `);
  const among = entries.map((e) => e.name);
  const unready = names(
    await q.query(sql`select name from idx where name = any(${among}) and not ready order by name`),
  );
  if (unready.length === 0) {
    return;
  }
  const job = await enqueue(q, branch, { kind: 'index', key: `index:${uid}`, tables: [uid], args: { tbl: uid } });
  await q.query(sql`update idx set job = ${job} where name = any(${unready})`);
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

// Removed only while `lease` holds the name; false: it does not.
export async function deleteHeldEntry(q: Q, name: string, lease: Lease): Promise<boolean> {
  const { rowCount } = await q.query(
    sql`delete from ${IDX} where name = ${name} and ${holding(indexLease(name), lease)}`,
  );
  return !!rowCount;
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
