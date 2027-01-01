import type pg from 'pg';
import type { Operation, Select, Wait } from '../../foundation/types/index.ts';
import type { Scope } from '../../foundation/db/index.ts';
import { admittedExclusively } from '../../runtime/draft-states/index.ts';
import { noted, writeTransaction } from '../../versioning/call-context/index.ts';
import { revertJob } from '../../runtime/jobs/index.ts';
import { tablesWrittenInDraft } from '../../data/indexes/index.ts';
import { LONG, fence, forgetDraft, revertDraft } from '../../versioning/branches/index.ts';
import { part, revertPart } from './commit-or-revert-part.ts';
import type { Handle } from './types.ts';

// Detaches the Draft's versions (rows, schemas, migration, unfinished jobs) at once; a job deletes them, waited for. A
// partial revert (`select`) finishes in the call: no job.
export async function revert(
  { engine, s }: Handle,
  branch: string,
  o: { select?: Select[] } & Wait = {},
): Promise<Operation> {
  const { select } = o;
  if (!select) {
    return engine.work.operation(s, await revertWhole(engine.db, s, branch), o);
  }

  await revertPart(engine, async (q) => {
    const p = await admittedExclusively(q, s, branch, 'revert(select)');
    const written = await tablesWrittenInDraft(q, p);
    await part(engine, q, { s, branch, p }, { select, op: 'revert(select)' });
    return [written, null];
  });
  return { done: true };
}

// Refused while a job is unfinished (cancel it first; a recompute finishes): the Draft gets the number below its own, so
// all its rows are invisible at once; a revert job deletes them in chunks, then drops the indexes of the tables created
// in it (generations `clean`). The Draft owes nothing then. Returns the job.
const revertWhole = (db: pg.Pool, s: Scope, branch: string): Promise<string> =>
  writeTransaction(db, async (c) => {
    const p = await admittedExclusively(c, s, branch, 'revert');
    await fence(c, p.branch, LONG);
    const written = await tablesWrittenInDraft(c, p);
    await revertDraft(c, p.branch);
    noted('revert', () => ({ branch: p.branch, draft: p.rev }));
    await forgetDraft(c, p.branch); // the old Draft's touches and whole merges go
    return String((await revertJob(c, p.branch, p.rev, written)).id);
  });
