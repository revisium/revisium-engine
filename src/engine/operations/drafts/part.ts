import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Select } from '../../foundation/types/index.ts';
import { point, type Q, type Scope } from '../../foundation/db/index.ts';
import type { Guarded } from '../../runtime/draft-guard/index.ts';
import { whileRenewing, type Lease } from '../../runtime/jobs/index.ts';
import { drafted, writeTransaction } from '../../versioning/calls/index.ts';
import { revisions } from '../../versioning/branches/index.ts';
import { dropOrphanIndexes } from '../../data/indexes/index.ts';
import { changeSets, partial, type Item } from '../partial/index.ts';
import type { Locked, Uses } from './types.ts';

// `ended`: a published or dropped set, which leaves; a commit's revision keeps `message`.
export type PartRequest = { select: Select[] | Item[]; op: Guarded; ended?: string; message?: string };

// Partial commit or revert of the Draft the caller locked and admitted for `op` (a commit never holds part of a job,
// a revert waits out a sweep); then change sets keep only their live changes. Returns the revision a commit made, with
// what the selection took along, or the Draft's version after a revert.
export async function part(
  engine: Uses,
  q: pg.PoolClient,
  { s, branch, p }: Locked,
  { select, op, ended, message }: PartRequest,
) {
  const isCommit = op === 'commit' || op === 'publishChangeSet';
  const along = await partial(engine, q, p.branch, { select, commit: isCommit, message });
  const after = await point(q, s, { branch, at: 'draft' }); // read again after the publish
  await (await changeSets(q, after)).prune(ended);
  if (!isCommit) {
    return drafted(q, after);
  }

  return withAlong(await newest(q, s, branch), along);
}

// The revision a commit made, as `revisions` lists it.
export const newest = async (q: Q, s: Scope, branch: string) => (await revisions(q, s, branch, { limit: 1 }))[0];

function withAlong<R extends object>(revision: R, along: Select[]) {
  if (!along.length) {
    return revision;
  }

  return { ...revision, along };
}

// A partial revert in its own transaction (`run` returns the tables written in the Draft before it, and its result); then
// the indexes of those it removed (created in the Draft) are dropped.
export async function revertPart<T>(engine: Uses, run: (q: pg.PoolClient) => Promise<[string[], T]>) {
  const [written, out] = await writeTransaction(engine.db, run);
  await dropOrphanIndexesInCall(engine, written);
  return out;
}

// No worker renews a call's lease: the call renews its own while the drops run.
async function dropOrphanIndexesInCall(engine: Uses, tables: string[]) {
  const lease: Lease = { holder: randomUUID(), ms: engine.lease };
  await whileRenewing(engine.db, lease, () => dropOrphanIndexes(engine.db, tables, lease));
}
