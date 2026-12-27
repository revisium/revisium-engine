import type { Q } from '../../../foundation/db/index.ts';
import { insertJob, type StepKind } from '../../jobs/index.ts';
import type { Storage } from '../storage.ts';
import { refused } from './refused.ts';

export const queueOwnerStep = (q: Q, branch: number, owner: string, step: string) =>
  insertJob(q, branch, { kind: 'owner', key: `${owner}-${step}`, args: { owner, step } });

// The step of an owner this engine lacks fails and is retried like any step error: the first-use check refuses such an
// engine anyway.
export const ownerKind = (storages: Storage[]): StepKind => ({
  step(c, job) {
    const step = storages.find((s) => s.name === job.args.owner)?.jobs?.[job.args.step];
    if (!step) {
      throw refused(`no upkeep step ${job.args.step} of owner ${job.args.owner} in this engine`);
    }
    return step(c, job);
  },
});
