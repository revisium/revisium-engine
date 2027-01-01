import type { Expect, Written } from '../../../engine/foundation/types/index.ts';
import type { Plugin } from '../../contract.ts';
import type { Info } from './file-versions.ts';
import { FILES } from './storage.ts';
import { uploadFile } from './upload.ts';

export type FilesApi = {
  upload(branch: string, table: string, id: string, fileId: string, info?: Info, opts?: Expect): Promise<Written>;
  usage(): Promise<{ files: number; bytes: number }>;
};

type Base = Parameters<NonNullable<Plugin['api']>>[0];

export function filesApi(base: Base, blank: Info): FilesApi {
  const { write, query, project } = base;
  return {
    upload: (...[branch, table, id, fileId, info = {}, o = {}]) =>
      uploadFile(write, blank, { branch, table, id, fileId, info, expect: o.expect }),
    async usage() {
      const [{ files, bytes }] = await query((own) => own(FILES).usage([project]));
      return { files, bytes };
    },
  };
}
