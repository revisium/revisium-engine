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
// holder took the name meanwhile (that index is theirs), and so does one whose mark fails; false: the name was lost.
export async function buildIndex(c: pg.PoolClient, name: string, lease: Lease): Promise<boolean> {
  const entry = await registered(c, name);
  if (!entry || entry.ready) {
    return true;
  }
  await createPhysicalIndex(c, name, entry, lease);
  const marked = await markHeldReady(c, name, lease).catch(async (e: unknown) => {
    await dropUnlessTaken(c, name, lease).catch(() => undefined);
    throw e;
  });
  if (!marked) {
    await dropUnlessTaken(c, name, lease);
  }
  return marked;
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

// Over any index of the name that is one of ours: an entry that is not ready may have one a killed build left (invalid),
// or a drop that died between its index and its entry. Not over one another holder of the name builds: the name lost,
// the build fails. Not over an index that is not ours (another table's, or a unique one): the name taken, the build
// fails and drops nothing.
async function createPhysicalIndex(c: pg.PoolClient, name: string, entry: Registered, lease: Lease): Promise<void> {
  const found = await indexOf(c, name);
  if (found && !found.ours) {
    throw nameTaken(name);
  }
  if (found && !(await dropUnlessTaken(c, name, lease))) {
    throw lostLease(indexLease(name));
  }
  await c.query(createIndexSql(name, entry.tbl, entry.spec));
  const built = await indexOf(c, name);
  if (!built?.valid || !built.ours) {
    throw nameTaken(name);
  }
  for (const statement of createStatisticsSql(entry.spec)) {
    await c.query(statement);
  }
}

const nameTaken = (name: string) => new Error(`index ${name} was not built: the name is taken`);

// The index of the name, if one is: whether it is valid, and whether it is ours (a non-unique index on `ver`); another
// relation of the name (a table) is none.
async function indexOf(q: Q, name: string): Promise<{ valid: boolean; ours: boolean } | undefined> {
  const { rows } = await q.query(sql`
    select indisvalid as valid, indrelid = to_regclass(${`${SCHEMA}.ver`}) and not indisunique as ours
    from pg_index where indexrelid = to_regclass(${`${SCHEMA}.${name}`})
  `);
  return rows[0];
}

// Under the lease of its name, `c` outside a transaction, as a concurrent drop needs: the entry is marked not ready, in
// a transaction that finds its table still without a version, then the index goes, still under the name, and then the
// entry, in a transaction that finds the table still gone. The index is dropped only while no other holder took the name
// (`dropUnlessTaken`, with its limit). A drop that fails keeps the entry for its retry; a table that comes back
// meanwhile keeps its entry, not ready, for its build. An entry whose index was never built (another
// relation, or an index not ours, holds its name) has only the entry to remove.
export async function dropHeldOrphanIndex(c: pg.PoolClient, name: string, lease: Lease): Promise<void> {
  if (!(await alone(c, () => unmarkedIfOrphan(c, name, lease)))) {
    return;
  }
  if ((await indexOf(c, name))?.ours && !(await dropUnlessTaken(c, name, lease))) {
    throw lostLease(indexLease(name));
  }
  await alone(c, () => removedIfOrphan(c, name, lease));
}
