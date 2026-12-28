// Rows, not session locks: any pooler keeps them. The table is named with its schema: an index builder works outside a
// transaction.
import sql, { type Sql } from 'sql-template-tag';
import { type Q, SCHEMA, ident } from '../../../foundation/db/index.ts';

export type Lease = { holder: string; ms: number };

const LEASE = ident(`${SCHEMA}.lease`);

const until = (ms: number) => sql`clock_timestamp() + ${ms} * interval '1 millisecond'`;

// Taken when it is free or lapsed, and `only` holds: a row then.
export const taking = (name: string, l: Lease, only: Sql = sql`true`) => sql`
  insert into ${LEASE} select ${name}, ${l.holder}, ${until(l.ms)} where ${only}
  on conflict (name) do update set holder = excluded.holder, until = excluded.until where lease.until < clock_timestamp()
  returning name`;

export const take = async (q: Q, name: string, l: Lease) => !!(await q.query(taking(name, l))).rowCount;

// Every lease of the holder renewed; the names it still holds.
export const renew = async (q: Q, l: Lease): Promise<string[]> =>
  (await q.query(sql`update ${LEASE} set until = ${until(l.ms)} where holder = ${l.holder} returning name`)).rows.map(
    (r) => r.name,
  );

export const release = (q: Q, name: string, l: Lease) =>
  q.query(sql`delete from ${LEASE} where name = ${name} and holder = ${l.holder}`);

export const jobLease = (id: string) => `job:${id}`;

// The lease, held by its holder and not lapsed: a condition another owner's statement takes. It locks the lease row, so
// no other holder takes the name before the statement's transaction ends.
export const holding = (name: string, l: Lease) =>
  sql`exists (select from ${LEASE} where name = ${name} and holder = ${l.holder} and until > clock_timestamp() for update)`;

// The name with `l`'s holder still, lapsed or not: no other holder took it.
export const heldBy = async (q: Q, name: string, l: Lease): Promise<boolean> =>
  (await q.query(sql`select exists (select from ${LEASE} where name = ${name} and holder = ${l.holder}) as held`))
    .rows[0].held;

export const holdsLocked = async (q: Q, name: string, l: Lease): Promise<boolean> =>
  (await q.query(sql`select ${holding(name, l)} as held`)).rows[0].held;
