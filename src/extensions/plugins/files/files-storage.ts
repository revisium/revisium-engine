import { readFileSync } from 'node:fs';
import type { Job, Outside, Point, Q, Storage } from '../../contract.ts';
import { RootFiles, type FilesAdmin } from './root-files.ts';
import { FilesStore } from './store/files-store.ts';
import { HeldKeys } from './store/held-keys.ts';

export class FilesStorage implements Storage<FilesStore, FilesAdmin> {
  readonly name = 'files';

  readonly format = 1;

  readonly ddl = readFileSync(new URL('./store/schema.sql', import.meta.url), 'utf8');

  open(q: Q, point?: Point): FilesStore {
    return new FilesStore(q, point);
  }

  switched(q: Q, job: Job): Promise<void> {
    return new HeldKeys(q).promote(job.id);
  }

  cleaned(q: Q, job: Job): Promise<void> {
    return new HeldKeys(q).releaseJob(job.id);
  }

  async purged(q: Q, gone: { project?: number }): Promise<void> {
    if (gone.project !== undefined) {
      await new HeldKeys(q).releaseProject(gone.project);
    }
  }

  admin(base: Outside): FilesAdmin {
    return new RootFiles(base, this);
  }
}
