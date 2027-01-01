import type { Ctx, Expect, PluginBase, Storage, Written } from '../../contract.ts';
import type { FileInfo } from './file/file-document.ts';
import type { FilesStore } from './store/files-store.ts';
import { FileUpload, type UploadRequest } from './upload/file-upload.ts';

export type FilesUsage = { files: number; bytes: number };

export type FilesApi = {
  upload(branch: string, table: string, id: string, fileId: string, info?: FileInfo, opts?: Expect): Promise<Written>;
  usage(): Promise<FilesUsage>;
};

export class ProjectFiles implements FilesApi {
  constructor(
    private readonly base: PluginBase,
    private readonly storage: Storage<FilesStore>,
  ) {}

  // With `expect` the write is exclusive: the row's version is checked first, as for a put.
  upload(
    branch: string,
    table: string,
    id: string,
    fileId: string,
    info: FileInfo = {},
    opts: Expect = {},
  ): Promise<Written> {
    const request: UploadRequest = { table, id, fileId, info, expect: opts.expect };
    const exclusive = request.expect !== undefined;

    return this.base.write(branch, (ctx) => this.uploadIn(ctx, request), exclusive);
  }

  async usage(): Promise<FilesUsage> {
    const { base, storage } = this;
    const [usage] = await base.query((own) => own(storage).held.usage([base.project]));

    return { files: usage.files, bytes: usage.bytes };
  }

  private uploadIn(ctx: Ctx, request: UploadRequest): Promise<Written> {
    return new FileUpload(ctx, request, this.storage).run();
  }
}
