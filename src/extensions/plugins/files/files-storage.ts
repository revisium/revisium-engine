import { readFileSync } from 'node:fs';
import type { Job, Outside, Point, Q, Storage } from '../../contract.ts';
import { FileHolds } from './file-holds.ts';
import { FilesAdminApi, type FilesAdmin } from './files-admin.ts';
import { promoteHolds, releaseJobHolds, releaseProjectHolds } from './store/holds.ts';

const PACKAGE_JOBS = ['import', 'apply'];

export class FilesStorage implements Storage<FileHolds, FilesAdmin> {
  readonly name = 'files';

  readonly format = 1;

  readonly ddl = readFileSync(new URL('./store/schema.sql', import.meta.url), 'utf8');

  open(q: Q, point?: Point): FileHolds {
    return new FileHolds(q, point);
  }

  async switched(q: Q, job: Job): Promise<void> {
    if (isPackageJob(job)) {
      await promoteHolds(q, job.id);
    }
  }

  async cleaned(q: Q, job: Job): Promise<void> {
    if (isPackageJob(job)) {
      await releaseJobHolds(q, job.id);
    }
  }

  async purged(q: Q, gone: { project?: number }): Promise<void> {
    if (gone.project !== undefined) {
      await releaseProjectHolds(q, gone.project);
    }
  }

  admin(base: Outside): FilesAdmin {
    return new FilesAdminApi(base, this);
  }
}

function isPackageJob(job: Job): boolean {
  return PACKAGE_JOBS.includes(job.kind);
}
