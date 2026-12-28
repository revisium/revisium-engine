import type pg from 'pg';
import sql from 'sql-template-tag';
import { SCHEMA, type Q } from '../../../foundation/db/index.ts';
import { release, take, type Lease } from '../../../runtime/jobs/index.ts';
import { createIndexSql, createStatisticsSql, dropIndexSql, dropLeftoverSql } from '../ddl.ts';
import {
  deleteEntry,
  deleteHeldEntry,
  indexLease,
  markReady,
  orphanIndex,
  registered,
  type Registered,
} from './registry.ts';

const POLL_MS = 50;

// Builders and drops of one index name take turns under its lease. The lease is polled, never waited for in a
// statement: a waiting statement holds a snapshot, and the holder's `create index concurrently` waits for every
// snapshot, so the two would deadlock.
export async function holdingLease(q: Q, index: string, lease: Lease, work: () => Promise<void>): Promise<void> {
  const name = indexLease(index);
  while (!(await take(q, name, lease))) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  try {
    await work();
  } finally {
    await release(q, name, lease);
  }
}

export async function buildIndex(c: pg.PoolClient, name: string, lease: Lease): Promise<void> {
  await holdingLease(c, name, lease, async () => {
    // Read under the lease: another builder may have built it, or a revert dropped it, meanwhile.
    const entry = await registered(c, name);
    if (!entry || entry.ready) {
      return;
    }
    await createPhysicalIndex(c, name, entry);
    await markReady(c, name);
  });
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

/** `q` is outside a transaction, as a concurrent drop needs. */
async function dropIndex(q: Q, name: string): Promise<void> {
  await q.query(dropIndexSql(name));
  await deleteEntry(q, name);
}

// `lease`: renewed by its holder for as long as the drops run.
export async function dropOrphanIndexes(db: pg.Pool, tables: string[], lease: Lease): Promise<void> {
  const c = await db.connect();
  try {
    for (let name = await orphanIndex(c, tables); name; name = await orphanIndex(c, tables)) {
      await dropOrphanIndex(c, name, lease);
    }
  } finally {
    c.release();
  }
}

// Under the name's lease. An entry whose index was never built (another relation holds its name) has only the entry to
// remove.
export async function dropOrphanIndex(q: Q, name: string, lease: Lease): Promise<void> {
  await holdingLease(q, name, lease, async () => {
    if ((await isValid(q, name)) === undefined) {
      await deleteEntry(q, name);
      return;
    }
    await dropIndex(q, name);
  });
}

// As `dropOrphanIndex` under the lease, the entry removed only while `lease` still holds the name; false: it does not.
export async function dropHeldOrphanIndex(q: Q, name: string, lease: Lease): Promise<boolean> {
  if ((await isValid(q, name)) !== undefined) {
    await q.query(dropIndexSql(name));
  }
  return deleteHeldEntry(q, name, lease);
}
