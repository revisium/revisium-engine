import type { Q, Scope } from '../../foundation/db/index.ts';
import { lockDraft } from '../../versioning/branches/index.ts';
import { UNFINISHED } from '../jobs/index.ts';
import { type Guarded, rulesOf } from './guards.ts';
import { refuseJobIn, rules } from './rules.ts';

export async function admit(q: Q, branch: number, op: Guarded) {
  // An import or apply refuses every Draft change: its generation takes in no other write.
  await refuseJobIn(q, branch, UNFINISHED, ['import', 'apply']);
  for (const rule of rulesOf(op)) {
    await rules[rule](q, branch);
  }
}

// Admitted in the transaction that locked the branch row, so no job starts between the check and the change.
// oxlint-disable-next-line max-params -- the Draft (scope, branch), the operation and the lock mode of every Draft change
export async function admitted(q: Q, s: Scope, branch: string, op: Guarded, exclusive = false) {
  const p = await lockDraft(q, s, branch, exclusive);
  await admit(q, p.branch, op);
  return p;
}
