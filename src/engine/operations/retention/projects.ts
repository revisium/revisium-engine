import type pg from 'pg';
import { EngineError, type Wait } from '../../foundation/types/index.ts';
import { lockProject, type Q } from '../../foundation/db/index.ts';
import { admit } from '../../runtime/draft-states/index.ts';
import { writeTransaction } from '../../versioning/call-context/index.ts';
import { softDeleteProject, softRestoreProject } from '../../versioning/branches/index.ts';
import type { Work } from './locking.ts';
import { admitPurge, purging } from './purge-request.ts';
import { lockedProject, projectBranches, purgedBranches } from './store/family.ts';

type Named = { id: number; deleted: string | null };

export function projectRetention(db: pg.Pool, work: Work) {
  return {
    deleteProject: (name: string) => writeTransaction(db, (q) => deleteProject(q, name)),
    restoreProject: (name: string) => writeTransaction(db, (q) => restoreProject(q, name)),
    purgeProject: async (name: string, o: Wait = {}) =>
      purging(work, await writeTransaction(db, (q) => purgeProject(q, name)), o),
  };
}

// Its handles and every name in it answer not_found; restore brings back the branches that were live then.
async function deleteProject(q: Q, name: string): Promise<void> {
  if (name === 'default') {
    throw new EngineError('invalid_state', 'project default cannot be deleted');
  }

  const p = await liveProjectLocked(q, name);
  await admitBranches(q, p, 'deleteBranch');
  await softDeleteProject(q, p.id);
}

async function restoreProject(q: Q, name: string) {
  const p = await deletedProjectLocked(q, name);
  await admitBranches(q, p, 'restoreBranch');
  await softRestoreProject(q, p.id, p.deleted);
  return { name };
}

// Final, as a job of its first branch: every branch, then its owners' records (contract/storage.ts), requests, itself.
async function purgeProject(q: Q, name: string): Promise<string> {
  const p = await deletedProjectLocked(q, name);
  const { rows } = await purgedBranches(q, p.id);
  const branches = rows.map((b) => b.id);
  return admitPurge(q, p.id, { branch: rows.find((b) => b.first).id, args: { branches, project: p.id } });
}

async function liveProjectLocked(q: Q, name: string): Promise<Named> {
  const p = await projectNamed(q, name);
  if (!p || p.deleted) {
    throw new EngineError('not_found', `no such project: ${name}`);
  }

  await lockProject(q, p.id);
  return p;
}

async function deletedProjectLocked(q: Q, name: string): Promise<{ id: number; deleted: string }> {
  const p = await projectNamed(q, name);
  if (!p) {
    throw new EngineError('not_found', `no such project: ${name}`);
  }

  if (!p.deleted) {
    throw new EngineError('invalid_state', `project ${name} is not deleted`);
  }

  await lockProject(q, p.id);
  return { id: p.id, deleted: p.deleted };
}

async function projectNamed(q: Q, name: string): Promise<Named | undefined> {
  const {
    rows: [p],
  } = await lockedProject(q, name);
  return p;
}

// Its branches (live, or deleted with it), rows locked, each passing the guard of `op`.
async function admitBranches(q: Q, p: Named, op: 'deleteBranch' | 'restoreBranch') {
  const { rows } = await projectBranches(q, p.id, p.deleted);
  for (const b of rows) {
    await admit(q, b.id, op);
  }
}
