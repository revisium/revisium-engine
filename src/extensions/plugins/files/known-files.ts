import type { Node } from '../../contract.ts';
import type { FileValue } from './file-value.ts';
import type { FileVersion } from './file-version.ts';
import { filesOf, type Row } from './row-files.ts';

export type LostFile = { rowId: string; file: FileValue };

export class KnownFiles {
  private readonly byRow = new Map<string, Map<string, FileValue>>();

  private readonly storedRows: Set<string>;

  constructor(
    private readonly nodes: Node[],
    stored: Row[],
    private readonly version: FileVersion,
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

  lostIn(rows: Row[]): LostFile[] {
    return rows.filter((row) => this.storedRows.has(row.id)).flatMap((row) => this.lostInRow(row));
  }

  private lostInRow(row: Row): LostFile[] {
    const unknown = filesOf(this.nodes, row.data).filter((data) => !this.of(row.id, data.fileId));

    return unknown.map((data) => ({ rowId: row.id, file: this.version.value(data) }));
  }

  private addFilesOf(row: Row): void {
    for (const data of filesOf(this.nodes, row.data)) {
      this.add(row.id, this.version.value(data));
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
