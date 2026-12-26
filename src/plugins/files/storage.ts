import { readFileSync } from 'node:fs';
import type { Job, Storage } from '../authoring.ts';
import { openHolds, type Holds } from './holds.ts';
import type { Usage } from './store/holds.ts';
import { promoteHolds, releaseJobHolds, releaseProjectHolds } from './store/holds.ts';

export type FilesAdmin = {
  freed(): Promise<string[]>;
  forgetFreed(keys: string[]): Promise<void>;
  usage(projects?: string[]): Promise<Usage[]>;
};

const PACKAGE_JOBS = ['import', 'apply'];

export const FILES: Storage<Holds, FilesAdmin> = {
  name: 'files',
  format: 1,
  ddl: readFileSync(new URL('./store/schema.sql', import.meta.url), 'utf8'),
  open: openHolds,

  async switched(q, job) {
    if (isPackageJob(job)) {
      await promoteHolds(q, job.id);
    }
  },

  async cleaned(q, job) {
    if (isPackageJob(job)) {
      await releaseJobHolds(q, job.id);
    }
  },

  async purged(q, gone) {
    if (gone.project !== undefined) {
      await releaseProjectHolds(q, gone.project);
    }
  },

  // oxlint-disable-next-line no-restricted-properties -- the plugin API's query, not SQL
  admin: ({ query, call }) => ({
    freed: () => query((own) => own(FILES).freed()),
    forgetFreed: (keys) => call((own) => own(FILES).forget(keys)),
    usage: (projects) => query((own) => own(FILES).usage(projects)),
  }),
};

function isPackageJob(job: Job): boolean {
  return PACKAGE_JOBS.includes(job.kind);
}
