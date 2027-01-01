import { point, type Point, type Q, type Scope } from '../../foundation/db/index.ts';
import { EngineError, type At } from '../../foundation/types/index.ts';
import { checking, locked } from '../call-context/index.ts';
import { lockedDraft, shareBranch } from './store/locks.ts';

// Locks the branch row `for share` as the first statement of a write transaction: a running migration, commit or
// revert finishes first, and every later statement sees what it committed. `exclusive` (a write that checks versions)
// also waits for and blocks every other writer. A call with `expectDraft` locks exclusively; the Draft is checked
// against it there, and its version moves at the commit (calls `touchLockedDrafts`).
export async function lockDraft(q: Q, s: Scope, branch: string, exclusive = false): Promise<Point> {
  const p = await lockedDraft(q, s, branch, exclusive || checking());
  if (!p) {
    throw new EngineError('not_found', `no such branch: ${branch}`);
  }
  await locked(q, p);
  return p;
}

// A point that must stay while the caller reads it (a merge's source): its branch row share-locked, then resolved again,
// so a squash deciding meanwhile either waits or has removed it (not_found).
export async function sourcePoint(q: Q, s: Scope, at: At): Promise<Point> {
  await shareBranch(q, (await point(q, s, at)).branch);
  return point(q, s, at);
}
