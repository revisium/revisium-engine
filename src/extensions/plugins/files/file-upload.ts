import { EngineError, type Written } from '../../../engine/foundation/types/index.ts';
import type { Ctx, Storage, Table } from '../../contract.ts';
import { KEYWORD } from './file-documents.ts';
import type { FileHolds } from './file-holds.ts';
import type { FileData, FileValue, Info } from './file-value.ts';
import type { FileVersion } from './file-version.ts';
import { filesOf, mapFiles } from './row-files.ts';
import { tableNamed } from './table-named.ts';

export type UploadRequest = { table: string; id: string; fileId: string; info: Info; expect?: string };

type StoredRow = { uid: string; data: unknown };

type UploadedRow = { row: StoredRow; data: unknown; file: FileValue };

export class FileUpload {
  constructor(
    private readonly ctx: Ctx,
    private readonly version: FileVersion,
    private readonly request: UploadRequest,
    private readonly storage: Storage<FileHolds>,
  ) {}

  async run(): Promise<Written> {
    const table = await tableNamed(this.ctx, this.request.table);
    const [row] = await this.ctx.store.byId(table.uid, [this.request.id]);

    await this.refuseChangedRow(row);

    const uploaded = this.rowWithUploadedFile(table, row);

    await this.holdUploaded(uploaded.file);
    await this.writeRow(uploaded);

    return { version: await this.versionOf(uploaded.row) };
  }

  private async refuseChangedRow(row: StoredRow | undefined): Promise<void> {
    const { table, id, expect } = this.request;

    if (expect === undefined) {
      return;
    }

    if (!row || (await this.versionOf(row)) !== expect) {
      throw new EngineError('conflict', `changed since read: ${id}`, [{ table, id }]);
    }
  }

  private rowWithUploadedFile(table: Table, row: StoredRow | undefined): UploadedRow {
    if (!row) {
      throw this.noSuchFile(table);
    }

    const data = mapFiles(table.nodes, row.data, (file) => this.uploadedIfNamed(file));
    const uploaded = filesOf(table.nodes, data)
      .filter((file) => this.isNamed(file))
      .at(-1);

    if (!uploaded) {
      throw this.noSuchFile(table);
    }

    return { row, data, file: this.version.value(uploaded) };
  }

  private uploadedIfNamed(file: FileData): FileData {
    if (!this.isNamed(file)) {
      return file;
    }

    return this.version.value(file).uploaded(this.request.info).data;
  }

  private isNamed(file: FileData): boolean {
    return file.fileId === this.request.fileId;
  }

  private noSuchFile(table: Table): EngineError {
    const { fileId, id } = this.request;

    return new EngineError('not_found', `no file ${fileId} in ${table.name}/${id}`);
  }

  private async holdUploaded(file: FileValue): Promise<void> {
    const holds = this.ctx.own(this.storage);
    const { fileId } = this.request;
    const held = await holds.held([fileId]);

    if (held.some((hold) => !file.sameBytesAs(hold.info ?? {}))) {
      throw new EngineError('exists', `file ${fileId} is held with another hash or size: write a new file`);
    }

    await holds.hold([{ key: fileId, info: this.version.members(file.data) }]);
  }

  private async writeRow(uploaded: UploadedRow): Promise<void> {
    const { table, id } = this.request;

    await this.ctx.write(table, [{ uid: uploaded.row.uid, id, data: uploaded.data }], KEYWORD);
  }

  private async versionOf(row: StoredRow): Promise<string> {
    const [version] = await this.ctx.versions(this.request.table, [row.uid]);

    return version;
  }
}
