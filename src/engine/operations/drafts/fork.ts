import { EngineError, type At } from '../../foundation/types/index.ts';
import { lockProject, point } from '../../foundation/db/index.ts';
import { writeTransaction } from '../../versioning/call-context/index.ts';
import { branchInfo, insertFork } from '../../versioning/branches/index.ts';
import type { Handle } from './types.ts';

// A new branch sees its parent's lineage cut at the fork revision, plus itself. Under the project lock: the revision is
// a fork point before a squash decides, or not found (retention). Returns it as `branches` lists it.
export async function fork({ engine, s }: Handle, name: string, from: At) {
  const fromDraft = !('rev' in from) && from.at === 'draft';
  if (fromDraft) {
    throw new EngineError('unsupported', 'fork from a Draft');
  }

  return writeTransaction(engine.db, async (c) => {
    await lockProject(c, s.project);
    await insertFork(c, s.project, await point(c, s, from), name);
    return branchInfo(c, s, name);
  });
}
