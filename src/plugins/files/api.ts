import type { Expect, Written } from '../../engine/foundation/types/index.ts';
import type { Plugin } from '../authoring.ts';
import type { Info } from './releases.ts';
import { FILES } from './storage.ts';
import { uploadFile } from './upload.ts';

export type FilesApi = {
  upload(branch: string, table: string, id: string, fileId: string, info?: Info, opts?: Expect): Promise<Written>;
  usage(): Promise<{ files: number; bytes: number }>;
};

type Base = Parameters<NonNullable<Plugin['api']>>[0];

// oxlint-disable-next-line no-restricted-properties -- the plugin API's query, not SQL
export function filesApi({ write, query, project }: Base, blank: Info): FilesApi {
  return {
    upload: (...[branch, table, id, fileId, info = {}, o = {}]) =>
      uploadFile(write, blank, { branch, table, id, fileId, info, expect: o.expect }),
    async usage() {
      const [{ files, bytes }] = await query((own) => own(FILES).usage([project]));
      return { files, bytes };
    },
  };
}
