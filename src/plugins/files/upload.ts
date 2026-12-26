import { EngineError, type Expect, type Written } from '../../engine/foundation/types/types.ts';
import type { Ctx, Plugin } from '../authoring.ts';
import { KEYWORD, ownMembers, type File, type Info } from './releases.ts';
import { FILES } from './storage.ts';
import { tableOf } from './tables.ts';
import { mapFiles } from './values.ts';

export type Write = Parameters<NonNullable<Plugin['api']>>[0]['write'];

export type UploadArgs = [branch: string, table: string, id: string, fileId: string, info?: Info, opts?: Expect];

type Upload = { table: string; id: string; fileId: string; info: Info; expect?: string };

// With `expect` the write is exclusive: the row's version is checked first, as for a put.
export function uploadFile(write: Write, blank: Info, args: UploadArgs) {
  const [branch, table, id, fileId, info = {}, o = {}] = args;
  const upload: Upload = { table, id, fileId, info, expect: o.expect };
  return write(branch, (ctx) => markUploaded(ctx, upload, blank), o.expect !== undefined);
}

async function markUploaded(ctx: Ctx, upload: Upload, blank: Info): Promise<Written> {
  const { table, id, fileId } = upload;
  const t = await tableOf(ctx, table);
  const [row] = await ctx.store.byId(t.uid, [id]);
  if (upload.expect !== undefined && (row && (await ctx.versions(table, [row.uid]))[0]) !== upload.expect) {
    throw new EngineError('conflict', `changed since read: ${id}`, [{ table, id }]);
  }
  let file: File | undefined;
  const data =
    row &&
    mapFiles(t.nodes, row.data, (f) => {
      if (f.fileId !== fileId) {
        return f;
      }
      file = uploaded(f, upload, blank);
      return file;
    });
  if (!file) {
    throw new EngineError('not_found', `no file ${fileId} in ${table}/${id}`);
  }
  await holdUploaded(ctx, fileId, ownMembers(blank, file));
  await ctx.write(table, [{ uid: row.uid, id, data }], KEYWORD);
  const [written] = await ctx.versions(table, [row.uid]);
  return { version: written };
}

function uploaded(f: File, upload: Upload, blank: Info): File {
  const { fileId, info } = upload;
  const described = f.status === 'pending' && f.hash ? ownMembers(blank, f) : {};
  if (described.hash && differsFrom(f, info)) {
    throw new EngineError('exists', `file ${fileId}: its hash or size is not the one described`);
  }
  const members = ownMembers(blank, { ...blank, hash: `sha1:${fileId}`, ...described, ...info });
  return { ...f, status: 'uploaded', url: `/files/${fileId}`, ...members };
}

function differsFrom(f: File, info: Info): boolean {
  return (!!info.hash && info.hash !== f.hash) || (info.size !== undefined && info.size !== f.size);
}

// A held key names its bytes for good (old revisions name the file by id): no project uploads it again with another
// hash or size.
async function holdUploaded(ctx: Ctx, fileId: string, kept: Info): Promise<void> {
  const holds = await ctx.own(FILES).held([fileId]);
  if (holds.some((h) => h.info?.hash !== kept.hash || h.info?.size !== kept.size)) {
    throw new EngineError('exists', `file ${fileId} is held with another hash or size: write a new file`);
  }
  await ctx.own(FILES).hold([{ key: fileId, info: kept }]);
}
