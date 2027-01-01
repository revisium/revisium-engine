import {
  methodsOf,
  type Asset,
  type Ctx,
  type Event,
  type Node,
  type Plugin,
  type PluginBase,
  type RowsEvent,
} from '../../contract.ts';
import { FILE_DOCUMENT, KEYWORD } from './file/file-document.ts';
import { FilesStorage } from './files-storage.ts';
import { fileAssets } from './packages/file-assets.ts';
import { rowsWithRestoredFiles } from './packages/restore-files.ts';
import { ProjectFiles, type FilesApi } from './project-files.ts';
import type { FilesAdmin } from './root-files.ts';
import { FileFields } from './rows/file-fields.ts';
import { rowsWithKeptFiles } from './rows/kept-files.ts';

class FilesPlugin implements Plugin<FilesApi, FilesAdmin> {
  readonly keyword = KEYWORD;

  readonly builtins = { 'builtin:File': FILE_DOCUMENT };

  readonly storage = new FilesStorage();

  async prepare(ctx: Ctx, e: Event): Promise<void> {
    if (!this.writesFiles(e)) {
      return;
    }

    if (e.restore) {
      e.rows = await rowsWithRestoredFiles(ctx, e, this.storage);
      return;
    }

    e.rows = await rowsWithKeptFiles(ctx, e, this.storage);
  }

  assets(nodes: Node[], data: unknown): Asset[] {
    return fileAssets(nodes, data);
  }

  api(base: PluginBase): FilesApi {
    return methodsOf(new ProjectFiles(base, this.storage), ['upload', 'usage']);
  }

  // An upload's own write carries its files as it marked them; a row of a partial commit or revert holds each
  // field's file as its side has it.
  private writesFiles(e: Event): e is RowsEvent {
    return e.kind === 'rows' && e.by !== KEYWORD && !e.partial && new FileFields(e.nodes).any;
  }
}

export const files: Plugin<FilesApi, FilesAdmin> = new FilesPlugin();
