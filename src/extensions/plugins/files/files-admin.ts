import type { Outside, Storage } from '../../contract.ts';
import type { FileHolds } from './file-holds.ts';
import type { Usage } from './store/holds.ts';

export type FilesAdmin = {
  freed(): Promise<string[]>;
  forgetFreed(keys: string[]): Promise<void>;
  usage(projects?: string[]): Promise<Usage[]>;
};

export class FilesAdminApi implements FilesAdmin {
  constructor(
    private readonly base: Outside,
    private readonly storage: Storage<FileHolds>,
  ) {}

  freed(): Promise<string[]> {
    const { base, storage } = this;

    return base.query((own) => own(storage).freed());
  }

  forgetFreed(keys: string[]): Promise<void> {
    return this.base.call((own) => own(this.storage).forget(keys));
  }

  usage(projects?: string[]): Promise<Usage[]> {
    const { base, storage } = this;

    return base.query((own) => own(storage).usage(projects));
  }
}
