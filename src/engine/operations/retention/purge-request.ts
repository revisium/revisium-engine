import { EngineError, type Operation, type Wait } from '../../foundation/types/index.ts';
import type { Q } from '../../foundation/db/index.ts';
import { firstUnfinishedNonUpkeepJob } from '../../runtime/jobs/index.ts';
import { noted } from '../../versioning/call-context/index.ts';
import type { Work } from './locking.ts';
import { insertPurge, requestNamesJob } from './store/purge.ts';

export type PurgeJob = { branch: number; args: { branches: number[]; project?: number } };

// None of the branches may have an unfinished job (index builds included; a squash ends by itself on a deleted
// branch), no stored request may name one of their jobs (its retry would replay a job that is gone).
export async function admitPurge(q: Q, project: number, job: PurgeJob): Promise<string> {
  const { branches } = job.args;
  noted('scope', () => ({ project, branches }));
  const j = await firstUnfinishedNonUpkeepJob(q, branches);
  if (j) {
    throw new EngineError('job_pending', `job ${j.id} is unfinished`);
  }

  if (await requestNamesJob(q, project, branches)) {
    throw new EngineError('invalid_state', 'a stored request names a job of these branches: forgetRequests first');
  }

  return insertPurge(q, job.branch, job.args);
}

// A purge as an operation: its job removes its own row at the end, so it is waited for by id alone.
export async function purging(work: Work, id: string, o: Wait): Promise<Operation> {
  if (o.wait === false) {
    return { job: id, done: false };
  }

  await work.gone(id);
  return { job: id, done: true };
}
