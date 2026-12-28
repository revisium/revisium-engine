import type pg from 'pg';
import sql from 'sql-template-tag';
import { SCHEMA, type Q } from '../../../foundation/db/index.ts';
import type { Lease } from '../../../runtime/jobs/index.ts';
import { createIndexSql, createStatisticsSql, dropIndexSql, dropLeftoverSql } from '../ddl.ts';
import { deleteHeldEntry, markHeldReady, registered, type Registered } from './registry.ts';

// Under the lease of its name: the entry is read there, as another builder may have built it, or a revert dropped it,
// meanwhile. The entry is marked ready only while `lease` still holds the name; false: it does not.
export async function buildIndex(c: pg.PoolClient, name: string, lease: Lease): Promise<boolean> {
  const entry = await registered(c, name);
  if (!entry || entry.ready) {
    return true;
  }
  await createPhysicalIndex(c, name, entry);
  return markHeldReady(c, name, lease);
}

async function createPhysicalIndex(c: pg.PoolClient, name: string, entry: Registered): Promise<void> {
  if ((await isValid(c, name)) === false) {
    await c.query(dropLeftoverSql(name));
  }
  await c.query(createIndexSql(name, entry.tbl, entry.spec));
  if (!(await isValid(c, name))) {
    throw new Error(`index ${name} was not built: the name is taken`);
  }
  for (const statement of createStatisticsSql(entry.spec)) {
    await c.query(statement);
  }
}

async function isValid(q: Q, name: string): Promise<boolean | undefined> {
  const { rows } = await q.query(
    sql`select indisvalid as ok from pg_index where indexrelid = to_regclass(${`${SCHEMA}.${name}`})`,
  );
  return rows[0]?.ok;
}

// Under the lease of its name, `q` outside a transaction, as a concurrent drop needs. An entry whose index was never
// built (another relation holds its name) has only the entry to remove; the entry is removed only while `lease` still
// holds the name. False: it does not.
export async function dropHeldOrphanIndex(q: Q, name: string, lease: Lease): Promise<boolean> {
  if ((await isValid(q, name)) !== undefined) {
    await q.query(dropIndexSql(name));
  }
  return deleteHeldEntry(q, name, lease);
}
