import type { Put } from '../../../contract.ts';
import { FileValue } from '../file/file-value.ts';
import type { FileFields } from './file-fields.ts';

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

  isStored(rowId: string): boolean {
    return this.storedRows.has(rowId);
  }

  lostKeys(rows: Put[]): string[] {
    return rows.filter((row) => this.isStored(row.id)).flatMap((row) => this.lostInRow(row));
  }

  private add(rowId: string, file: FileValue): void {
    const files = this.filesOfRow(rowId);
    const known = files.get(file.data.fileId);

    if (known?.isUploaded && !file.isUploaded) {
      return;
    }

    files.set(file.data.fileId, file);
  }

  private lostInRow(row: Put): string[] {
    const unknown = this.fields.list(row.data).filter((data) => !this.of(row.id, data.fileId));

    return unknown.map((data) => data.fileId);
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
