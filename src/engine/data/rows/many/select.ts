import { EngineError, type Expect, type RowSet } from '../../../foundation/types/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { columned, compileQuery, queryRows, served, whereSql } from '../../reads/index.ts';
import type { Compiled } from '../../tables/index.ts';
import { byIds, expect } from '../client-writes/expect.ts';
import { BULK } from '../write-path/lock.ts';
import { LIST, type Uses } from '../types.ts';

export type ByFilter = Exclude<RowSet, { ids: string[] }>;

// Rows of an id list (each must exist and match the expected version): the rows and the job's selection by uid.
export async function selectByIds(
  engine: Pick<Uses, 'plugins' | 'edges' | 'ctxOf'>,
  ctx: Ctx,
  t: Compiled,
  { ids, options }: { ids: string[]; options: Expect },
) {
  if (ids.length > LIST) {
    throw new EngineError('too_large', `more than ${LIST} ids: use a filter`);
  }
  const version = options.expect;
  await expect(
    engine,
    ctx,
    t,
    ids.map((id) => ({ id, expect: version })),
  );
  const found = await byIds(ctx, t, t.name, ids);

  return { found, select: { uids: found.map((r) => r.uid) } };
}

// Rows of a filter, read now when an index serves it (found null: the job reads them; a big table refuses an unserved
// scan); the job's selection: the filter, compiled now so a bad one is refused before it is queued.
export async function selectByFilter(engine: Pick<Uses, 'edges' | 'scanLimit'>, ctx: Ctx, t: Compiled, rows: ByFilter) {
  const ask = await compileQuery(engine.edges, ctx, t.nodes, { where: rows.where, take: BULK + 1 });
  const where = columned(t.schema, ask.where);
  whereSql(where);
  const implied = await served(ctx.q, engine, t, { request: ask }).catch((e) =>
    e.code === 'scan_refused' ? null : Promise.reject(e),
  );
  if (implied === null) {
    return { found: null, select: { where } };
  }
  const ids = (await queryRows(ctx.q, ctx.p, t, { request: ask, implied })).map((r: { id: string }) => r.id);

  return { found: await ctx.store.byId(t.uid, ids), select: { where } };
}
