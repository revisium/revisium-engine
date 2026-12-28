import type { At, Paging } from '../../foundation/types/types.ts';
import { snapshot } from '../../foundation/db/index.ts';
import { readPage } from '../../foundation/kit/page.ts';
import { getRow, listRows } from '../../versioning/versions/index.ts';
import { asRead, shown } from './shown.ts';
import type { Handle } from './types.ts';

export const get = ({ engine, s }: Handle, at: At, name: string, id: string) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const t = await engine.schemas.table(q, p, name);
    const row = await getRow(q, p, t.uid, id);
    if (!row) {
      return row;
    }
    const [read] = await shown(engine, { q, p }, t.nodes, [row]);

    return asRead(read);
  });

export const list = ({ engine, s }: Handle, at: At, name: string, { after, limit }: Paging = {}) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const t = await engine.schemas.table(q, p, name);
    const read = (n: number) => listRows(q, p, t.uid, { after, limit: n });
    const page = await readPage(limit, read, (r) => r.id);

    return { ...page, items: (await shown(engine, { q, p }, t.nodes, page.items)).map(asRead) };
  });
