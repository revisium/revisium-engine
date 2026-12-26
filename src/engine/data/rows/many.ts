// Many rows at once: patch, patchMany, removeMany (rows.ts plans a patch; many rows: a bulk job, kinds.ts), all through
// `many`.
import {
  EngineError,
  type Expect,
  type Operation,
  type RowSet,
  type SchemaPatch,
  type Wait,
  type Written,
} from '../../foundation/types/types.ts';
import { served } from '../reads/admission.ts';
import { columned, queryRows, whereSql } from '../reads/store/query.ts';
import { compileQuery } from '../reads/query.ts';
import { versionsOf } from '../reads/rows.ts';
import type { InDraft, Guarded } from '../../runtime/draft-guard/guards.ts';
import type { Work } from '../../runtime/jobs/control.ts';
import { change } from './kinds.ts';
import { plan } from './rows.ts';
import type { Ctx, CtxOf, Plugin } from '../../runtime/plugin-host/plugin.ts';
import type { Scope } from '../../foundation/db/store.ts';
import { pending } from '../../versioning/calls/store/requests.ts';
import type { Compiled, Schemas } from '../tables/catalog.ts';
import { specsOfTable } from '../indexes/index.ts';
import type { Edges } from '../refs/edges.ts';
import { LIST, byIds, expect } from './authored.ts';
import { BULK, type WritePath } from './write.ts';

type Uses = {
  plugins: Plugin[];
  schemas: Schemas;
  edges: Edges;
  path: WritePath;
  ctxOf: CtxOf;
  inDraft: InDraft;
  work: Work;
  scanLimit: number;
};
// What `many` does to each row: a JSON Patch (rows.ts plans it), or the row removed.
type How = { patch: SchemaPatch[] } | { remove: true };
type ByFilter = Exclude<RowSet, { ids: string[] }>;

// patch, patchMany, removeMany (rows.ts): the rows selected, then the change planned, under the exclusive lock (versions,
// then existence, then validity); up to BULK rows changed at once through the bulk kind's `change` and `replace`, more by
// a bulk job (an id list resolved to uids; a filter a big table would refuse goes there unprobed). patch returns the row's
// version; patchMany and removeMany an operation, its result the rows written (changed or removed).
export async function many(
  engine: Uses,
  s: Scope,
  branch: string,
  op: Guarded,
  name: string,
  rows: RowSet,
  how: How,
  o: Wait & Expect = {},
): Promise<Operation | Written> {
  const out = await engine.inDraft(
    s,
    branch,
    op,
    async (ctx) => {
      const t = await engine.schemas.table(ctx.q, ctx.p, name);
      const { found, select } =
        'ids' in rows
          ? await selectByIds(engine, ctx, t, name, rows.ids, o)
          : await selectByFilter(engine, ctx, t, rows);
      const args: any = {
        ...('patch' in how ? await plan(engine, ctx, t, how.patch) : { table: name, ...how }),
        ...select,
      };
      const changedNow = found !== null && found.length <= BULK;
      if (!changedNow) return ctx.enqueue({ kind: op, tables: [t.uid], args });
      const changed = found.map((r) => change(args, r as any));
      const written = await engine.path.replace(ctx, [{ name, was: found, out: changed }]);
      if (op !== 'patch') return { done: true, result: { rows: written }, ...pending() };
      const [version] = await versionsOf(engine, ctx.q, ctx.p, t.nodes, [found[0].uid]);
      return { version, ...pending() };
    },
    true,
  );
  return typeof out === 'string' ? engine.work.operation(s, out, o) : out;
}

// Rows of an id list (each must exist and match its expected version): the rows and the job's selection by uid.
async function selectByIds(engine: Uses, ctx: Ctx, t: Compiled, name: string, ids: string[], o: Expect) {
  if (ids.length > LIST) throw new EngineError('too_large', `more than ${LIST} ids: use a filter`);
  await expect(
    engine,
    ctx,
    t,
    name,
    ids.map((id) => ({ id, expect: o.expect })),
  );
  const found = await byIds(ctx, t, name, ids);
  return { found, select: { uids: found.map((r) => r.uid) } };
}

// Rows of a filter, read now when an index serves it (found null: the job reads them; a big table refuses an unserved
// scan); the job's selection: the filter, compiled now so a bad one is refused before it is queued.
async function selectByFilter(engine: Uses, ctx: Ctx, t: Compiled, rows: ByFilter) {
  const ask = await compileQuery(engine.edges, ctx, t.nodes, { where: rows.where, take: BULK + 1 });
  const where = columned(t.schema, ask.where);
  whereSql(where);
  const implied = await served(
    ctx.q,
    t.uid,
    t.schema,
    specsOfTable(engine.edges, t.schema),
    ask,
    engine.scanLimit,
  ).catch((e) => (e.code === 'scan_refused' ? null : Promise.reject(e)));
  const found =
    implied === null
      ? null
      : await ctx.store.byId(
          t.uid,
          (await queryRows(ctx.q, ctx.p, t.uid, t.schema, ask, implied)).map((r: { id: string }) => r.id),
        );
  return { found, select: { where } };
}
