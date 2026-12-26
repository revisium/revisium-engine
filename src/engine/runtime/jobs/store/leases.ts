// Leases (table `lease`): an attempt at a job (`job:<id>`) and a builder of an index (`index:<name>`) hold one, by a token
// and a time; it is renewed while the holder works (a heartbeat, and each step's commit) and removed when it ends. Once a
// lease lapses (its process died) another worker takes it. Rows, not session locks: any pooler keeps them. The table is
// named with its schema: an index builder works outside a transaction.
import sql from 'sql-template-tag';
import type { Q } from '../../../foundation/db/store.ts';
import { SCHEMA } from '../../../foundation/db/store/fragments.ts';
import { ident } from '../../../foundation/db/store/fragments.ts';

export type Lease = { holder: string; ms: number };
const LEASE = ident(`${SCHEMA}.lease`);
// The end of a lease of `ms` milliseconds from now.
const until = (ms: number) => sql`clock_timestamp() + ${ms} * interval '1 millisecond'`;
// Lease `name` taken when it is free or lapsed: a row then.
export const taking = (name: string, l: Lease) => sql`
  insert into ${LEASE} values (${name}, ${l.holder}, ${until(l.ms)})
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
