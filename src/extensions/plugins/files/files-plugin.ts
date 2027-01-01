import {
  fields,
  type Asset,
  type Ctx,
  type Event,
  type Node,
  type Plugin,
  type PluginBase,
  type RowsEvent,
} from '../../contract.ts';
import { KEYWORD } from './file-documents.ts';
import type { FileData } from './file-value.ts';
import { FileVersion } from './file-version.ts';
import type { FilesAdmin } from './files-admin.ts';
import { FilesProjectApi, type FilesApi } from './files-api.ts';
import { FilesStorage } from './files-storage.ts';
import { KnownFiles, type LostFile } from './known-files.ts';
import { refusePendingUploads } from './pending-uploads.ts';
import { assetsOf, filesOf, mapFiles, type Row } from './row-files.ts';
import type { Hold } from './store/holds.ts';
import { tableNamed } from './table-named.ts';

export class FilesPlugin implements Plugin<FilesApi, FilesAdmin> {
  readonly keyword = KEYWORD;

  readonly builtins: Record<string, object>;

  readonly storage = new FilesStorage();

  private readonly version: FileVersion;

  constructor(version = 3) {
    this.version = new FileVersion(version);
    this.builtins = { 'builtin:File': this.version.document };
  }

  async prepare(ctx: Ctx, e: Event): Promise<void> {
    if (!this.holdsFilesToKeep(e)) {
      return;
    }

    if (e.restore) {
      e.rows = await this.rowsWithRestoredFiles(ctx, e);
      return;
    }

    e.rows = await this.rowsWithKeptFiles(ctx, e);
  }

  beforeCommit(ctx: Ctx): Promise<void> {
    return refusePendingUploads(ctx);
  }

  assets(nodes: Node[], data: unknown): Asset[] {
    return assetsOf(nodes, data);
  }

  api(base: PluginBase): FilesApi {
    return new FilesProjectApi(base, this.version, this.storage);
  }

  private async rowsWithKeptFiles(ctx: Ctx, e: RowsEvent): Promise<Row[]> {
    const known = await this.knownFiles(ctx, e);

    return e.rows.map((row) => ({
      ...row,
      data: mapFiles(e.nodes, row.data, (file) => this.keptFile(known, row, file)),
    }));
  }

  private async rowsWithRestoredFiles(ctx: Ctx, e: RowsEvent): Promise<Row[]> {
    const files = e.rows.flatMap((row) => filesOf(e.nodes, row.data));
    const held = await this.holdSharedFiles(ctx, files);

    return e.rows.map((row) => ({
      ...row,
      data: mapFiles(e.nodes, row.data, (file) => this.restoredFile(file, held)),
    }));
  }

  private async holdSharedFiles(ctx: Ctx, files: FileData[]): Promise<Hold[]> {
    const holds = ctx.own(this.storage);
    const held = await holds.held(
      files.map((file) => file.fileId),
      ctx.job?.id,
    );
    const shared = files.filter((file) => this.isHeldAlike(file, held));

    await holds.hold(
      shared.map((file) => ({ key: file.fileId, info: this.version.members(file) })),
      ctx.job?.id,
    );

    return held;
  }

  // An upload's own write carries its files as it marked them.
  private holdsFilesToKeep(e: Event): e is RowsEvent {
    return e.kind === 'rows' && e.by !== KEYWORD && fields(e.nodes, KEYWORD).length > 0;
  }

  private async knownFiles(ctx: Ctx, e: RowsEvent): Promise<KnownFiles> {
    const table = await tableNamed(ctx, e.table);
    const stored = await ctx.store.everHeld(
      table.uid,
      e.rows.map((row) => row.id),
    );
    const known = new KnownFiles(e.nodes, stored, this.version);

    await this.knowHeldFiles(ctx, known, known.lostIn(e.rows));

    return known;
  }

  private async knowHeldFiles(ctx: Ctx, known: KnownFiles, lost: LostFile[]): Promise<void> {
    if (!lost.length) {
      return;
    }

    const held = await ctx.own(this.storage).held(lost.map((l) => l.file.data.fileId));

    for (const hold of held.filter((h) => h.mine)) {
      for (const l of lost.filter((x) => x.file.data.fileId === hold.key)) {
        known.add(l.rowId, l.file.heldAs(hold));
      }
    }
  }

  private keptFile(known: KnownFiles, row: Row, file: FileData): FileData {
    const stored = known.of(row.id, file.fileId);

    if (stored) {
      return { ...file, ...stored.data };
    }

    return this.version.pending(file.fileId).data;
  }

  private restoredFile(file: FileData, held: Hold[]): FileData {
    if (this.isHeldAlike(file, held)) {
      return file;
    }

    return this.version.value(file).reset().data;
  }

  private isHeldAlike(file: FileData, held: Hold[]): boolean {
    const value = this.version.value(file);

    return held.some((hold) => hold.key === file.fileId && value.sameBytesAs(hold.info ?? {}));
  }
}

export function filesPlugin(version = 3): Plugin<FilesApi, FilesAdmin> {
  return new FilesPlugin(version);
}

export const files = filesPlugin();
