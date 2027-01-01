import type { Ctx, Put, RowsEvent, Storage } from '../../../contract.ts';
import type { FileData } from '../file/file-document.ts';
import { FileValue } from '../file/file-value.ts';
import { Receipt } from '../file/receipt.ts';
import type { FilesStore } from '../store/files-store.ts';
import { EarlierFiles, type LostFile } from './earlier-files.ts';
import { FileFields } from './file-fields.ts';
import { tableNamed } from './table-named.ts';

export async function rowsWithKeptFiles(ctx: Ctx, e: RowsEvent, storage: Storage<FilesStore>): Promise<Put[]> {
  const fields = new FileFields(e.nodes);
  const earlier = await earlierFilesOf(ctx, e, fields);

  await addHeldFiles(ctx, storage, earlier, earlier.lostIn(e.rows));

  return e.rows.map((row) => ({
    ...row,
    data: fields.replace(row.data, (file) => keptFile(earlier, row.id, file)),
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

async function addHeldFiles(
  ctx: Ctx,
  storage: Storage<FilesStore>,
  earlier: EarlierFiles,
  lost: LostFile[],
): Promise<void> {
  if (!lost.length) {
    return;
  }

  const held = await ctx.own(storage).held.lockedAmong(lost.map((l) => l.file.data.fileId));

  for (const hold of held.filter((h) => h.mine)) {
    const uploaded = FileValue.uploaded(new Receipt(hold.key, hold.receipt));

    for (const l of lost.filter((x) => x.file.data.fileId === hold.key)) {
      earlier.add(l.rowId, uploaded);
    }
  }
}

function keptFile(earlier: EarlierFiles, rowId: string, file: FileData): FileData {
  const stored = earlier.of(rowId, file.fileId);

  if (stored) {
    return stored.data;
  }

  return FileValue.pending(file.fileId).data;
}
