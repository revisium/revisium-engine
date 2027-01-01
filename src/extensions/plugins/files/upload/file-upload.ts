import { EngineError, type Ctx, type Found, type Storage, type Table, type Written } from '../../../contract.ts';
import { KEYWORD, type FileData, type FileInfo } from '../file/file-document.ts';
import { FileValue } from '../file/file-value.ts';
import type { Receipt } from '../file/receipt.ts';
import { FileFields } from '../rows/file-fields.ts';
import { tableNamed } from '../rows/table-named.ts';
import type { FilesStore } from '../store/files-store.ts';
import { refuseTakenKey } from './taken-key.ts';

export type UploadRequest = { table: string; id: string; fileId: string; info: FileInfo; expect?: string };

type UploadedRow = { row: Found; data: unknown; receipt: Receipt; described: FileInfo[] };

export class FileUpload {
  constructor(
    private readonly ctx: Ctx,
    private readonly request: UploadRequest,
    private readonly storage: Storage<FilesStore>,
  ) {}

  async run(): Promise<Written> {
    const table = await tableNamed(this.ctx, this.request.table);
    const [row] = await this.ctx.store.byId(table.uid, [this.request.id]);

    await this.refuseChangedRow(row);

    const uploaded = this.rowWithUploadedFile(table, row);

    await this.holdUploaded(uploaded);
    await this.writeRow(uploaded);

    return { version: await this.versionOf(uploaded.row) };
  }

  private async refuseChangedRow(row: Found | undefined): Promise<void> {
    const { table, id, expect } = this.request;

    if (expect === undefined) {
      return;
    }

    if (!row || (await this.versionOf(row)) !== expect) {
      throw new EngineError('conflict', `changed since read: ${id}`, [{ table, id }]);
    }
  }

  private rowWithUploadedFile(table: Table, row: Found | undefined): UploadedRow {
    const fields = new FileFields(table.nodes);
    const named = this.namedFiles(fields, row);
    const last = named.at(-1);

    if (!row || !last) {
      throw new EngineError('not_found', `no file ${this.request.fileId} in ${table.name}/${this.request.id}`);
    }

    const receipt = last.receiptOfUpload(this.request.info);
    const data = fields.replace(row.data, (file) => this.uploadedIfNamed(file));
    const described = named.flatMap((file) => file.description() ?? []);

    return { row, data, receipt, described };
  }

  private namedFiles(fields: FileFields, row: Found | undefined): FileValue[] {
    if (!row) {
      return [];
    }

    return fields
      .list(row.data)
      .filter((file) => this.isNamed(file))
      .map((file) => new FileValue(file));
  }

  // Each place of the file keeps its own description under what the host reports.
  private uploadedIfNamed(file: FileData): FileData {
    if (!this.isNamed(file)) {
      return file;
    }

    return FileValue.uploaded(new FileValue(file).receiptOfUpload(this.request.info)).data;
  }

  private isNamed(file: FileData): boolean {
    return file.fileId === this.request.fileId;
  }

  private async holdUploaded({ receipt, described }: UploadedRow): Promise<void> {
    const { held, freed } = this.ctx.own(this.storage);
    const holds = await held.lockedAmong([receipt.fileId]);
    const isFreed = await freed.has(receipt.fileId);

    refuseTakenKey(
      receipt,
      described,
      holds.map((hold) => hold.receipt),
      isFreed,
    );
    await held.hold([receipt]);
  }

  private async writeRow(uploaded: UploadedRow): Promise<void> {
    const { table, id } = this.request;

    await this.ctx.write(table, [{ uid: uploaded.row.uid, id, data: uploaded.data }], KEYWORD);
  }

  private async versionOf(row: Found): Promise<string> {
    const [version] = await this.ctx.versions(this.request.table, [row.uid]);

    return version;
  }
}
