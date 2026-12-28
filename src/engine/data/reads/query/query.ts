import type { At, Query, Row } from '../../../foundation/types/types.ts';
import { snapshot } from '../../../foundation/db/index.ts';
import { readPage } from '../../../foundation/kit/page.ts';
import { asRead, shown } from '../shown.ts';
import { countRows } from '../store/count.ts';
import { queryRows } from '../store/rows.ts';
import { walkIndexOrder } from '../store/scan.ts';
import type { Handle } from '../types.ts';
import { served } from './admission/served.ts';
import { columned } from './columns.ts';
import { compileQuery } from './links.ts';
import type { Count, Request } from './types.ts';

// One row more read: `next` is the last row's id, the query's `after`.
export async function query(handle: Handle, at: At, name: string, request: Query) {
  const read = async (n: number) => (await select(handle, at, name, { ...request, take: n })) as Row[];

  return readPage(request.take, read, (r) => r.id);
}

export const count = (handle: Handle, at: At, name: string, { where, upTo }: Count & Pick<Query, 'where'>) =>
  select(handle, at, name, { where, count: { upTo } }) as Promise<number>;

// A query and a count are admitted alike.
const select = ({ engine, s }: Handle, at: At, name: string, request: Request) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const t = await engine.schemas.table(q, p, name);
    const asked = await compileQuery(engine.edges, engine.ctxOf(q, p), t.nodes, request);
    columned(t.schema, asked.where); // its refusals come before scan admission
    const implied = await served(q, engine, t, asked);
    if (implied) {
      await walkIndexOrder(q);
    }
    if (asked.count) {
      return countRows(q, p, t, { query: asked, implied });
    }
    const rows = await queryRows(q, p, t, { query: asked, implied });

    return (await shown(engine, { q, p }, t.nodes, rows)).map(asRead);
  });
