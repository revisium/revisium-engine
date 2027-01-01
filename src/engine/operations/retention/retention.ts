// Retention: soft delete, restore and purge of branches and projects; pins; squash by a policy (after commits) or on
// demand; forgetting stored requests. Nothing is removed unless a host call or a configured policy asks.
import type pg from 'pg';
import type { Retention, SquashOptions, Wait } from '../../foundation/types/index.ts';
import type { Scope } from '../../foundation/db/index.ts';
import { forgetRequests } from '../../versioning/call-context/index.ts';
import { deleteBranch, purgeBranch, restoreBranch, type Cascade } from './branches.ts';
import { locked, type Handle, type Work } from './locking.ts';
import { pin, policyOf, setRetention, unpin } from './settings.ts';
import { squashBranch } from './squash-request.ts';

export function retention(db: pg.Pool, work: Work, s: Scope) {
  const h: Handle = { db, work, s };
  return {
    deleteBranch: (branch: string, o: Cascade = {}) => deleteBranch(h, branch, o),
    restoreBranch: (branch: string, o: Cascade = {}) => restoreBranch(h, branch, o),
    purgeBranch: (branch: string, o: Cascade & Wait = {}) => purgeBranch(h, branch, o),
    pin: (rev: string, label: string) => pin(h, rev, label),
    unpin: (rev: string) => unpin(h, rev),
    setRetention: (policy: Retention | 'off' | null, o: { branch?: string } = {}) => setRetention(h, policy, o),
    retention: (branch: string) => policyOf(h, branch),
    squash: (branch: string, o: SquashOptions = {}) => squashBranch(h, branch, o),
    // Stored request ids older than `before` (ISO time): a retry with one is a new call.
    forgetRequests: (before: string) =>
      locked(h, async (q) => ({ forgotten: (await forgetRequests(q, s.project, before)).rowCount ?? 0 })),
  };
}
