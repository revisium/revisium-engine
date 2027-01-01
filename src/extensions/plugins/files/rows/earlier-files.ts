import type { Put } from '../../../contract.ts';
import { FileValue } from '../file/file-value.ts';
import type { FileFields } from './file-fields.ts';

export type LostFile = { rowId: string; file: FileValue };

export class EarlierFiles {
  private readonly byRow = new Map<string, Map<string, FileValue>>();

  private readonly storedRows: Set<string>;

  constructor(
    private readonly fields: FileFields,
    stored: Put[],
  ) {
    this.storedRows = new Set(stored.map((row) => row.id));

    for (const row of stored) {
      this.addFilesOf(row);
    }
  }

  of(rowId: string, fileId: string): FileValue | undefined {
    return this.byRow.get(rowId)?.get(fileId);
  }

  add(rowId: string, file: FileValue): void {
    const files = this.filesOfRow(rowId);
    const known = files.get(file.data.fileId);

    if (known?.isUploaded && !file.isUploaded) {
      return;
    }

    files.set(file.data.fileId, file);
  }

  lostIn(rows: Put[]): LostFile[] {
    return rows.filter((row) => this.storedRows.has(row.id)).flatMap((row) => this.lostInRow(row));
  }

  private lostInRow(row: Put): LostFile[] {
    const unknown = this.fields.list(row.data).filter((data) => !this.of(row.id, data.fileId));

    return unknown.map((data) => ({ rowId: row.id, file: new FileValue(data) }));
  }

  private addFilesOf(row: Put): void {
    for (const data of this.fields.list(row.data)) {
      this.add(row.id, new FileValue(data));
    }
  }

  private filesOfRow(rowId: string): Map<string, FileValue> {
    let files = this.byRow.get(rowId);

    if (!files) {
      files = new Map();
      this.byRow.set(rowId, files);
    }

    return files;
  }
}
