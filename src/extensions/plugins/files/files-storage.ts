import { readFileSync } from 'node:fs';
import { methodsOf, type Job, type Outside, type Point, type Q, type Storage } from '../../contract.ts';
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

  async switched(q: Q, job: Job): Promise<void> {
    if (stagesHolds(job)) {
      await new HeldKeys(q).promote(job.id);
    }
  }

  async cleaned(q: Q, job: Job): Promise<void> {
    if (stagesHolds(job)) {
      await new HeldKeys(q).releaseJob(job.id);
    }
  }

  async purged(q: Q, gone: { project?: number }): Promise<void> {
    if (gone.project !== undefined) {
      await new HeldKeys(q).releaseProject(gone.project);
    }
  }

  admin(base: Outside): FilesAdmin {
    return methodsOf(new RootFiles(base, this), ['freed', 'forgetFreed', 'usage']);
  }
}

// Only a package's rows stage holds; another job's switch or cleanup has none to scan for.
function stagesHolds(job: Job): boolean {
  return job.kind === 'import' || job.kind === 'apply';
}
