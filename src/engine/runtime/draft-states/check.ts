import type { Q, Scope } from '../../foundation/db/index.ts';
import { lockDraft } from '../../versioning/branches/index.ts';
import { UNFINISHED } from '../jobs/index.ts';
import { GUARDS, type Guarded } from './operation-table.ts';
import { refuseJobIn, rules } from './states.ts';

export async function admit(q: Q, branch: number, op: Guarded) {
  // An import or apply refuses every Draft change: its generation takes in no other write.
  await refuseJobIn(q, branch, UNFINISHED, ['import', 'apply']);
  for (const rule of GUARDS[op]) {
    await rules[rule](q, branch);
  }
}

// Admitted in the transaction that locked the branch row, so no job starts between the check and the change.
export async function admitted(q: Q, s: Scope, branch: string, op: Guarded) {
  const p = await lockDraft(q, s, branch);
  await admit(q, p.branch, op);
  return p;
}

export async function admittedExclusively(q: Q, s: Scope, branch: string, op: Guarded) {
  const p = await lockDraft(q, s, branch, true);
  await admit(q, p.branch, op);
  return p;
}
