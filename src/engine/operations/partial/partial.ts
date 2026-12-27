import type pg from 'pg';
import { EngineError, type Select } from '../../foundation/types/types.ts';
import type { Point } from '../../foundation/db/index.ts';
import { noted } from '../../versioning/calls/index.ts';
import { dropMigration, insertRev, moveHead } from '../../versioning/branches/index.ts';
import { hasChanges } from '../../versioning/versions/index.ts';
import { rowsFromFields } from './fields.ts';
import { checkLanding } from './landing.ts';
import { refuseIncomplete } from './refusals.ts';
import { startRun, uidsOf, type Run, type Uses } from './run.ts';
import type { Item } from './selection.ts';
import { takeSelection, type Taken } from './taken.ts';
import { nextRev, publish, unmerge, unpublish } from './store/partial.ts';

// A partial commit or revert of a selection; a commit's revision keeps `message`.
export type Part = { select: Select[] | Item[]; commit: boolean; message?: string };

// `branch`: the id of a branch the caller has locked (lockDraft). Returns what the selection took along.
export async function partial(engine: Uses, c: pg.PoolClient, branch: number, part: Part): Promise<Select[]> {
  const run = await startRun(engine, c, branch, part.commit);
  const taken = await takeSelection(run, part.select);
  refuseIncomplete(engine.edges, run, taken);
  await unmerge(c, run.branch);
  const result = part.commit
    ? await commitTaken(engine, run, taken, part.message)
    : await revertTaken(engine, run, taken);
  await checkLanding(engine, run, taken, result);
  return taken.along;
}

// The selected versions move to the next free number below the Draft's; the fields get a version built from them.
async function commitTaken(engine: Uses, run: Run, taken: Taken, message?: string): Promise<Point> {
  const r = await nextRev(run.c, run.branch);
  const fields = await rowsFromFields(engine, run, taken);
  await publish(run.c, run.draft, r, { whole: wholeUids(taken), fields });
  await insertRev(run.c, { branch: run.branch, rev: r }, engine.afterCommit(run.branch), message);
  noted('commit', () => ({ branch: run.branch, rev: r, parent: run.head.rev, partial: counts(taken) }));
  await moveHead(run.c, run.branch, r, taken.inMigration);
  const result = { branch: run.branch, rev: r };
  if (!(await hasChanges(run.c, run.head, result))) {
    throw new EngineError('no_changes', 'the selection equals Head');
  }

  return result;
}

// The selected versions leave the Draft; the fields get their Head values back.
async function revertTaken(engine: Uses, run: Run, taken: Taken): Promise<Point> {
  const fields = await rowsFromFields(engine, run, taken);
  await unpublish(run.c, run.draft, { whole: wholeUids(taken), fields });
  noted('revert', () => ({ branch: run.branch, draft: run.draft.rev, partial: counts(taken) }));
  if (taken.inMigration) {
    await dropMigration(run.c, run.branch);
  }

  return run.draft;
}

const wholeUids = (taken: Taken) => uidsOf(taken.chosen.filter((x) => taken.whole.has(x.uid)));

// Whole versions, and rows built from fields.
const counts = (taken: Taken) => ({ rows: taken.chosen.length - taken.fielded.length, fields: taken.fielded.length });
