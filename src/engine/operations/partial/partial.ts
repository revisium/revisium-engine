import type pg from 'pg';
import { EngineError, type Select } from '../../foundation/types/index.ts';
import type { Point } from '../../foundation/db/index.ts';
import { noted } from '../../versioning/call-context/index.ts';
import { dropMigration, insertRev, moveHead } from '../../versioning/branches/index.ts';
import { hasChanges } from '../../versioning/versions/index.ts';
import { rowsFromFields } from './fields.ts';
import { checkLanding } from './landing-checks.ts';
import { refuseIncomplete } from './refusals.ts';
import { draftTables, startRun, uidsOf, type Part, type Run, type Uses } from './request.ts';
import { takeSelection, type Taken } from './take-selection.ts';
import { nextRev, publish, unmerge, unpublish, type Writes } from './store/partial.ts';

// `branch`: the id of a branch the caller has locked (lockDraft). Returns what the selection took along.
export async function partial(engine: Uses, c: pg.PoolClient, branch: number, part: Part): Promise<Select[]> {
  const run = await startRun(c, branch, part);
  const taken = await takeSelection(run, part.select);
  const drafted = await draftTables(engine, run);
  refuseIncomplete(engine.edges, drafted, run, taken);
  await unmerge(c, run.branch);
  const writes = { whole: wholeUids(taken), fields: await rowsFromFields(engine, drafted, run, taken) };
  const result = run.commit ? await commitTaken(engine, run, taken, writes) : await revertTaken(run, taken, writes);
  await checkLanding(engine, run, taken, result);
  return taken.along;
}

// The selected versions move to the next free number below the Draft's; the fields get a version built from them.
async function commitTaken(engine: Uses, run: Run, taken: Taken, writes: Writes): Promise<Point> {
  const r = await nextRev(run.c, run.branch);
  await publish(run.c, run.draft, r, writes);
  await insertRev(run.c, { branch: run.branch, rev: r }, engine.afterCommit(run.branch), run.message);
  noted('commit', () => ({ branch: run.branch, rev: r, parent: run.head.rev, partial: counts(taken) }));
  await moveHead(run.c, run.branch, r, taken.inMigration);
  const result = { branch: run.branch, rev: r };
  if (!(await hasChanges(run.c, run.head, result))) {
    throw new EngineError('no_changes', 'the selection equals Head');
  }

  return result;
}

// The selected versions leave the Draft; the fields get their Head values back.
async function revertTaken(run: Run, taken: Taken, writes: Writes): Promise<Point> {
  await unpublish(run.c, run.draft, writes);
  noted('revert', () => ({ branch: run.branch, draft: run.draft.rev, partial: counts(taken) }));
  if (taken.inMigration) {
    await dropMigration(run.c, run.branch);
  }

  return run.draft;
}

const wholeUids = (taken: Taken) => uidsOf(taken.chosen.filter((x) => taken.whole.has(x.uid)));

// Whole versions, and rows built from fields.
const counts = (taken: Taken) => ({ rows: taken.chosen.length - taken.fielded.length, fields: taken.fielded.length });
