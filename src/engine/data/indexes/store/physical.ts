import type pg from 'pg';
import sql from 'sql-template-tag';
import { alone, SCHEMA, type Q } from '../../../foundation/db/index.ts';
import { heldBy, lostLease, type Lease } from '../../../runtime/jobs/index.ts';
import { createIndexSql, createStatisticsSql, dropIndexSql } from '../ddl.ts';
import {
  indexLease,
  markHeldReady,
  registered,
  removedIfOrphan,
  unmarkedIfOrphan,
  type Registered,
} from './registry.ts';

// Under the lease of its name: the entry is read there, as another builder may have built it, or a revert dropped it,
// meanwhile. The entry is marked ready only while `lease` still holds the name, and the job's lease is not checked
// there: what the entry says depends only on its spec, which the name encodes, so a builder holding the name publishes
// the same entry whichever attempt holds the job. A build that cannot mark it drops what it built, unless another
// holder took the name meanwhile (that index is theirs); false: the name was lost.
export async function buildIndex(c: pg.PoolClient, name: string, lease: Lease): Promise<boolean> {
  const entry = await registered(c, name);
  if (!entry || entry.ready) {
    return true;
  }
  await createPhysicalIndex(c, name, entry, lease);
  if (await markHeldReady(c, name, lease)) {
    return true;
  }
  await dropUnlessTaken(c, name, lease);
  return false;
}

// The lease re-read just before the drop narrows the window in which another holder takes the name and builds, it does
// not close it: a drop that comes after such a build removes that holder's index, leaving its entry ready without an
// index (its reads are slower, not wrong; a physical name per build, a follow-up, closes it). False: taken.
async function dropUnlessTaken(c: pg.PoolClient, name: string, lease: Lease): Promise<boolean> {
  if (!(await heldBy(c, indexLease(name), lease))) {
    return false;
  }
  await c.query(dropIndexSql(name));
  return true;
}

// Over any index of the name: an entry that is not ready may have one a killed build left (invalid), or a drop that
// died between removing the entry and the index (valid, its table's versions since restored or never back). Not over
// one another holder of the name builds: the name lost, the build fails.
async function createPhysicalIndex(c: pg.PoolClient, name: string, entry: Registered, lease: Lease): Promise<void> {
  if ((await isValid(c, name)) !== undefined && !(await dropUnlessTaken(c, name, lease))) {
    throw lostLease(indexLease(name));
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

// Under the lease of its name, `c` outside a transaction, as a concurrent drop needs: the entry is marked not ready, in
// a transaction that finds its table still without a version, then the index goes, still under the name, and then the
// entry, in a transaction that finds the table still gone. The index is dropped only while no other holder took the name
// (`dropUnlessTaken`, with its limit). A drop that fails keeps the entry for its retry; a table that comes back
// meanwhile keeps its entry, not ready, for its build. An entry whose index was never built (another
// relation holds its name) has only the entry to remove.
export async function dropHeldOrphanIndex(c: pg.PoolClient, name: string, lease: Lease): Promise<void> {
  if (!(await alone(c, () => unmarkedIfOrphan(c, name, lease)))) {
    return;
  }
  if ((await isValid(c, name)) !== undefined && !(await dropUnlessTaken(c, name, lease))) {
    throw lostLease(indexLease(name));
  }
  await alone(c, () => removedIfOrphan(c, name, lease));
}
