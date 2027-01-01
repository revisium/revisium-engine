import { fields, type Event, type Plugin } from '../../contract.ts';
import { filesApi, type FilesApi } from './api.ts';
import { refusePendingUploads } from './commit.ts';
import { BLANKS, DOCUMENTS, KEYWORD } from './file-versions.ts';
import { restoreFilesOfRows } from './restore.ts';
import { FILES, type FilesAdmin } from './storage.ts';
import { assetsOf } from './values.ts';
import { keepFilesOfRows } from './writes.ts';

type RowsEvent = Extract<Event, { kind: 'rows' }>;

export function filesPlugin(version = 3): Plugin<FilesApi, FilesAdmin> {
  const blank = BLANKS[version - 1];
  return {
    keyword: KEYWORD,
    builtins: { 'builtin:File': DOCUMENTS[version - 1] },

    async prepare(ctx, e) {
      if (!holdsFilesToKeep(e)) {
        return;
      }
      if (e.restore) {
        await restoreFilesOfRows(ctx, e, blank);
        return;
      }
      await keepFilesOfRows(ctx, e, blank);
    },

    beforeCommit: refusePendingUploads,
    assets: assetsOf,
    api: (base) => filesApi(base, blank),
    storage: FILES,
  };
}

export const files = filesPlugin();

// An upload's own write carries its files as it marked them.
function holdsFilesToKeep(e: Event): e is RowsEvent {
  return e.kind === 'rows' && e.by !== KEYWORD && fields(e.nodes, KEYWORD).length > 0;
}
