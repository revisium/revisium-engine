import type { Ctx, Put, RowsEvent, Storage } from '../../../contract.ts';
import type { FileData } from '../file/file-document.ts';
import { FileValue } from '../file/file-value.ts';
import { Receipt } from '../file/receipt.ts';
import { FileFields } from '../rows/file-fields.ts';
import type { FilesStore } from '../store/files-store.ts';
import type { Hold } from '../store/held-keys.ts';

export async function rowsWithRestoredFiles(ctx: Ctx, e: RowsEvent, storage: Storage<FilesStore>): Promise<Put[]> {
  const fields = new FileFields(e.nodes);
  const files = e.rows.flatMap((row) => fields.list(row.data));
  const held = await holdSharedFiles(ctx, storage, files);

  return e.rows.map((row) => ({
    ...row,
    data: fields.replace(row.data, (file) => restoredFile(file, held)),
  }));
}

async function holdSharedFiles(ctx: Ctx, storage: Storage<FilesStore>, files: FileData[]): Promise<Hold[]> {
  const { held } = ctx.own(storage);
  const job = ctx.job?.id;
  const holds = await held.lockedAmong(
    files.map((file) => file.fileId),
    job,
  );
  const shared = files.filter((file) => isShared(file, holds));

  await held.hold(
    shared.map((file) => new Receipt(file.fileId, file)),
    job,
  );

  return holds;
}

function restoredFile(file: FileData, held: Hold[]): FileData {
  if (isShared(file, held)) {
    return FileValue.uploaded(new Receipt(file.fileId, file)).data;
  }

  return new FileValue(file).describedPending().data;
}

function isShared(file: FileData, held: Hold[]): boolean {
  const described = new Receipt(file.fileId, file);

  return held.some((hold) => hold.key === file.fileId && described.sameBytes(hold.receipt));
}
