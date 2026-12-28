import type { JobsOptions } from '../../../foundation/types/index.ts';
import type { Scoped } from '../types.ts';

export function jobMethods({ engine: { work }, s }: Scoped) {
  return {
    jobs: (branch: string, o?: JobsOptions) => work.list(s, branch, o),
    job: (id: string) => work.one(s, id),
    waitJob: (id: string) => work.wait(s, id),
    cancelJob: (id: string) => work.cancel(s, id),
  };
}
