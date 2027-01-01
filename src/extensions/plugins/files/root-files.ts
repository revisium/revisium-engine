import type { Outside, Storage } from '../../contract.ts';
import type { FilesStore } from './store/files-store.ts';
import type { ProjectUsage } from './store/held-keys.ts';

export type FilesAdmin = {
  freed(): Promise<string[]>;
  forgetFreed(keys: string[]): Promise<void>;
  usage(projects?: string[]): Promise<ProjectUsage[]>;
};

export class RootFiles implements FilesAdmin {
  constructor(
    private readonly base: Outside,
    private readonly storage: Storage<FilesStore>,
  ) {}

  freed(): Promise<string[]> {
    const { base, storage } = this;

    return base.query((own) => own(storage).freed.list());
  }

  forgetFreed(keys: string[]): Promise<void> {
    return this.base.call((own) => own(this.storage).freed.forget(keys));
  }

  usage(projects?: string[]): Promise<ProjectUsage[]> {
    const { base, storage } = this;

    return base.query((own) => own(storage).held.usage(projects));
  }
}
