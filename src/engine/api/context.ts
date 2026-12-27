// What every call of an engine stands on: its parts (the classes Schemas and Edges, the hooks, the write path) and a
// context at a point. The hooks the write path calls, in this order: the built-ins check, references
// (features/refs/integrity.ts), declared indexes, then the plugins in theirs.
import pg from 'pg';
import { EngineError, type Hook } from '../foundation/types/types.ts';
import { DEFINITION, version } from '../foundation/schema-model/definitions.ts';
import { admitted, admittedExclusively, type InDraft, type Guarded } from '../runtime/draft-guard/index.ts';
import { enqueue, type Work } from '../runtime/jobs/index.ts';
import {
  queueOwnerStep,
  refuseSharedNames,
  type Ctx,
  type CtxOf,
  type Event,
  type Plugin,
  type Recorder,
  type Outside,
  type Own,
} from '../runtime/plugin-host/index.ts';
import { type Q, type Scope, SNAPSHOT, transaction } from '../foundation/db/index.ts';
import { writeTransaction, type Upkeep } from '../versioning/calls/index.ts';
import { leaveSets } from '../operations/partial/index.ts';
import { reads } from '../data/reads/store/reads.ts';
import { versionsOf } from '../data/reads/rows.ts';
import { alive } from '../versioning/branches/index.ts';
import { afterCommit } from '../operations/retention/store/retention.ts';
import { CATALOG, catalogRowWithLog, getRow } from '../versioning/versions/index.ts';
import { Schemas, kindOf, writeCatalog } from '../data/tables/catalog.ts';
import { dropOrphanIndexes, indexHooks, registerIndexes, specsOfTable } from '../data/indexes/index.ts';
import { writePath } from '../data/rows/write.ts';
import { Edges } from '../data/refs/edges.ts';
import { counts, integrity, linksFrom, references, referrers } from '../data/refs/integrity.ts';
import { derivation } from '../data/derive/dependants.ts';

// The parts of an engine over pool `db`; each feature takes the parts it uses. The recorder's storage (an audit module's)
// is owned like a plugin's.
export function compose(db: pg.Pool, plugins: Plugin[], rec?: Recorder) {
  const storages = [...plugins.flatMap((p) => p.storage ?? []), ...(rec ? [rec.storage] : [])];
  refuseSharedNames(storages);
  const schemas = new Schemas(plugins);
  const edges = new Edges(plugins);
  const hooks: Plugin[] = [];
  const path = writePath(hooks, (q, p, name) => schemas.table(q, p, name));
  const derived = derivation(plugins, path.write, schemas);
  // Declared indexes: the keyword's hooks; a schema written outside a job registers its indexes in that transaction.
  const indexes = {
    ...indexHooks,
    async after(ctx: Ctx, e: Event) {
      await indexHooks.after(ctx, e);
      if (e.kind === 'schema' && kindOf(e.table) === 'table' && !ctx.job)
        await registerIndexes(
          ctx.q,
          ctx.p.branch,
          (await getRow(ctx.q, ctx.p, CATALOG, e.table))!.uid,
          specsOfTable(edges, e.schema),
        );
    },
  };
  // A built-in at another version than the code's: its rows are not prepared (put, merge, partial field, a job), `upgrade` first.
  const current = {
    keyword: DEFINITION,
    async prepare(_: Ctx, e: Event) {
      const old =
        e.kind === 'rows' &&
        e.nodes.find(
          (n) =>
            n.ptr === '' && n.owner! in schemas.shipped && version(n.schema) !== version(schemas.shipped[n.owner!]),
        );
      if (old)
        throw new EngineError(
          'upgrade_required',
          `${e.table} uses ${old.owner} version ${version(old.schema)}; upgrade the branch first`,
          [{ table: old.owner! }],
        );
    },
  } as Plugin;
  hooks.push(current, integrity(edges, path.write, derived), indexes as Plugin, ...plugins);

  // A context at point `p`; inside a job, `p` is its generation.
  const ctxOf: CtxOf = (q, p, job) => {
    const ctx: Ctx = {
      q,
      p,
      job,
      store: reads(q, p),
      tables: () => schemas.tables(q, p),
      versions: async (name, uids) =>
        versionsOf({ plugins, edges, ctxOf }, q, p, (await schemas.table(q, p, name)).nodes, uids),
      write: async (name, rows, by) => {
        await path.write(ctx, [{ name, rows }], { event: by ? { by } : {} });
      },
      setSchema: async (name, edit) => {
        // the rest of the data (the log) is kept
        const r = (await catalogRowWithLog(q, p, name))!;
        await writeCatalog(q, p, [{ id: name, data: { ...r.data, schema: edit(r.data.schema) } }]);
      },
      enqueue: (j) => enqueue(q, p.branch, j),
      lock: (keys, exclusive) => path.lock(ctx, keys, exclusive),
      own: (s) => s.open(q, p),
      refs: {
        referrers: (t, id, after, limit) => referrers(edges, ctx, t, id, { after, limit }),
        counts: (t, id, upTo) => counts(edges, ctx, t, id, upTo),
        references: (t, field, after, limit) => references(edges, ctx, t, field, { after, limit }),
        linksFrom: (t, id) => linksFrom(edges, ctx, t, id),
        dependants: (name, changed) => derived.dependants(ctx, name, changed),
        edges: () => edges.visible(ctx),
      },
    };
    return ctx;
  };

  // A Draft change of `branch` of project `s` in transaction `c`, after the branch row is locked and the guard table admits `op`.
  const inTx = async <T>(c: pg.PoolClient, s: Scope, branch: string, op: Guarded, fn: (ctx: Ctx) => Promise<T>) =>
    fn(ctxOf(c, await admitted(c, s, branch, op)));
  // The same in a transaction of its own; exclusively: under the exclusive branch lock.
  const inDraft: InDraft = (s, branch, op, fn) => writeTransaction(db, (c) => inTx(c, s, branch, op, fn));
  const inDraftExclusively: InDraft = (s, branch, op, fn) =>
    writeTransaction(db, async (c) => fn(ctxOf(c, await admittedExclusively(c, s, branch, op))));

  // A touched Draft's change-set rows that it made no longer a change leave their sets; the recorder's upkeep steps
  // are jobs.
  const upkeep: Upkeep = { afterTouch: leaveSets, queueOwnerStep };

  const own =
    (q: Q): Own =>
    (s) =>
      s.open(q);
  // An owner's SQL outside any point (contract/storage.ts), for a handle of project `s` while it is live (deleted:
  // not_found): a read snapshot, or a write transaction.
  const outside = (s: Scope): Outside => ({
    query: (fn) => transaction(db, async (c) => fn(await alive(c, s.project).then(() => own(c))), SNAPSHOT),
    call: (fn) => writeTransaction(db, async (c) => fn(await alive(c, s.project).then(() => own(c)))),
  });

  return {
    db,
    plugins,
    storages,
    outside,
    hooks,
    schemas,
    edges,
    path,
    ctxOf,
    inTx,
    inDraft,
    inDraftExclusively,
    writeTransaction: <T>(fn: (c: pg.PoolClient) => Promise<T>) => writeTransaction(db, fn),
    rec,
    upkeep,
    afterCommit,
    dropOrphanIndexes,
  };
}
export type Parts = ReturnType<typeof compose>;
// What the API's handles share: the parts, the jobs' control (jobs/control.ts), the scan limit and the host's hook.
export type Core = Parts & { work: Work; scanLimit: number; admit?: Hook };
