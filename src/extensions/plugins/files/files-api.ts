import type { Expect, Written } from '../../../engine/foundation/types/index.ts';
import type { Ctx, PluginBase, Storage } from '../../contract.ts';
import type { FileHolds } from './file-holds.ts';
import { FileUpload, type UploadRequest } from './file-upload.ts';
import type { Info } from './file-value.ts';
import type { FileVersion } from './file-version.ts';

export type FilesApi = {
  upload(branch: string, table: string, id: string, fileId: string, info?: Info, opts?: Expect): Promise<Written>;
  usage(): Promise<{ files: number; bytes: number }>;
};

export class FilesProjectApi implements FilesApi {
  constructor(
    private readonly base: PluginBase,
    private readonly version: FileVersion,
    private readonly storage: Storage<FileHolds>,
  ) {}

  // With `expect` the write is exclusive: the row's version is checked first, as for a put.
  upload(
    branch: string,
    table: string,
    id: string,
    fileId: string,
    info: Info = {},
    opts: Expect = {},
  ): Promise<Written> {
    const request: UploadRequest = { table, id, fileId, info, expect: opts.expect };
    const exclusive = request.expect !== undefined;

    return this.base.write(branch, (ctx) => this.uploadIn(ctx, request), exclusive);
  }

  async usage(): Promise<{ files: number; bytes: number }> {
    const { base, storage } = this;
    const [usage] = await base.query((own) => own(storage).usage([base.project]));

    return { files: usage.files, bytes: usage.bytes };
  }

  private uploadIn(ctx: Ctx, request: UploadRequest): Promise<Written> {
    return new FileUpload(ctx, this.version, request, this.storage).run();
  }
}
