import type { Ctx, Put, RowsEvent, Storage } from '../../../contract.ts';
import type { FileData } from '../file/file-document.ts';
import { FileValue } from '../file/file-value.ts';
import { Receipt } from '../file/receipt.ts';
import type { FilesStore } from '../store/files-store.ts';
import { EarlierFiles } from './earlier-files.ts';
import { FileFields } from './file-fields.ts';
import { tableNamed } from './table-named.ts';

type HeldFiles = Map<string, FileValue>;

export async function rowsWithKeptFiles(ctx: Ctx, e: RowsEvent, storage: Storage<FilesStore>): Promise<Put[]> {
  const fields = new FileFields(e.nodes);
  const earlier = await earlierFilesOf(ctx, e, fields);
  const held = await heldFilesOf(ctx, storage, earlier.lostKeys(e.rows));

  return e.rows.map((row) => ({
    ...row,
    data: fields.replace(row.data, (file) => keptFile(earlier, held, row.id, file)),
  }));
}

async function earlierFilesOf(ctx: Ctx, e: RowsEvent, fields: FileFields): Promise<EarlierFiles> {
  const table = await tableNamed(ctx, e.table);
  const stored = await ctx.store.everHeld(
    table.uid,
    e.rows.map((row) => row.id),
  );

  return new EarlierFiles(fields, stored);
}

// The project's holds of the keys stored rows name and their versions no longer show (a squash removed them).
async function heldFilesOf(ctx: Ctx, storage: Storage<FilesStore>, lost: string[]): Promise<HeldFiles> {
  if (!lost.length) {
    return new Map();
  }

  const held = await ctx.own(storage).held.lockedAmong(lost);
  const mine = held.filter((hold) => hold.mine);

  return new Map(mine.map((hold) => [hold.key, FileValue.uploaded(new Receipt(hold.key, hold.receipt))]));
}

function keptFile(earlier: EarlierFiles, held: HeldFiles, rowId: string, file: FileData): FileData {
  const stored = earlier.of(rowId, file.fileId);

  if (stored) {
    return stored.data;
  }

  const kept = earlier.isStored(rowId) && held.get(file.fileId);

  if (kept) {
    return kept.data;
  }

  return FileValue.pending(file.fileId).data;
}
