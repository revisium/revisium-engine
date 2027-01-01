import type { Retention } from '../../foundation/types/index.ts';
import { point } from '../../foundation/db/index.ts';
import { branchId, locked, read, type Handle } from './locking.ts';
import { storedPolicy } from './policy.ts';
import { pinRev, unpinRev } from './store/pins.ts';
import { branchPolicy, inForce, projectPolicy } from './store/policy.ts';

// A pinned revision is never squashed (a label replaces the one before).
export const pin = (h: Handle, rev: string, label: string) =>
  locked(h, async (q) => {
    await pinRev(q, (await point(q, h.s, { rev })).rev, label);
  });

export const unpin = (h: Handle, rev: string) =>
  locked(h, async (q) => {
    await unpinRev(q, (await point(q, h.s, { rev })).rev);
  });

// The policy of the project, or of one branch (replacing the project's there; 'off': never automatically; null: the project's).
export async function setRetention(h: Handle, policy: Retention | 'off' | null, { branch }: { branch?: string }) {
  const v = storedPolicy(policy);
  await locked(h, async (q) => {
    if (branch) {
      await branchPolicy(q, await branchId(q, h.s, branch), v);
    } else {
      await projectPolicy(q, h.s.project, v);
    }
  });
}

export const policyOf = (h: Handle, branch: string) =>
  read(h, async (q) => (await inForce(q, await branchId(q, h.s, branch)))!.policy);
