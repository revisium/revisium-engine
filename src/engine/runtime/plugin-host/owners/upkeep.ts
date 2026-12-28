import type { Q } from '../../../foundation/db/index.ts';
import { insertJob, type StepKind } from '../../jobs/index.ts';
import type { Storage } from '../storage.ts';
import { EngineError } from '../../../foundation/types/index.ts';

export const queueOwnerStep = (q: Q, branch: number, owner: string, step: string) =>
  insertJob(q, branch, { kind: 'owner', key: `${owner}-${step}`, args: { owner, step } });

export const ownerKind = (storages: Storage[]): StepKind => ({
  step(c, job) {
    const step = storages.find((s) => s.name === job.args.owner)?.jobs?.[job.args.step];
    if (!step) {
      throw new EngineError('unsupported', `no upkeep step ${job.args.step} of owner ${job.args.owner} in this engine`);
    }
    return step(c, job);
  },
});
