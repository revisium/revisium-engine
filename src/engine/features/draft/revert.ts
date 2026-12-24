// Full revert of a branch's Draft.
import type pg from 'pg';
import { admitted } from '../../guards.ts';
import type { Scope } from '../../contract/store.ts';
import { LONG } from '../../jobs/generation.ts';
import { draftTables } from '../../store/indexes.ts';
import { revertJob } from '../../store/jobs.ts';
import { forgetDraft, revertDraft } from '../../store/branches.ts';
import { transaction } from '../../store/tx.ts';
import { noted } from '../../store/requests.ts';
import { fence } from '../../store/versions.ts';

// Refused while a job is unfinished (cancel it first; a recompute finishes): the Draft gets the number below its own, so
// all its rows are invisible at once; a revert job deletes them in chunks, then drops the indexes of the tables created
// in it (jobs/generation.ts `clean`). The Draft owes nothing then. Returns the job.
export const revert = (db: pg.Pool, s: Scope, branch: string): Promise<string> =>
  transaction(db, async (c) => {
    const p = await admitted(c, s, branch, 'revert', true);
    await fence(c, p.branch, LONG);
    const written = await draftTables(c, p);
    await revertDraft(c, p.branch);
    noted('revert', () => ({ branch: p.branch, draft: p.rev }));
    await forgetDraft(c, p.branch); // the old Draft's touches and whole merges go
    return String((await revertJob(c, p.branch, p.rev, written)).id);
  });
