// A schema save or a package started as a job of a Draft, an operation (the one helper, `job`): a migration (ops or a
// document; its report the result, dry or not), an upgrade of the built-ins, an import or apply (import.ts). A waited save returns once
// its own job has ended; the builds of the indexes it declared are in its `pending`.
import type pg from 'pg';
import type { Operation, SaveOptions, Wait } from '../../foundation/types/types.ts';
import type { Plan } from '../../runtime/jobs/jobs.ts';
import type { Work } from '../../runtime/jobs/control.ts';
import { admit, type InDraft, type Guarded } from '../../runtime/draft-guard/guards.ts';
import { admitImport, type Args as Package } from '../packages/import.ts';
import type { Ctx } from '../../runtime/plugin-host/plugin.ts';
import type { Scope } from '../../foundation/db/store.ts';
import { snapshot, transaction } from '../../foundation/db/store/tx.ts';
import { identify } from '../../foundation/schema-model/tree.ts';
import { version } from '../../foundation/schema-model/definitions.ts';
import { untouched } from '../../versioning/calls/store/requests.ts';
import { CATALOG, getRow } from '../../versioning/versions/store/versions.ts';
import { writeCatalog, type Schemas } from '../../data/tables/catalog.ts';
import { migrateJob, type Args } from './job.ts';
import { buildingJobs } from '../../data/indexes/index.ts';

type Uses = { db: pg.Pool; schemas: Schemas; inDraft: InDraft; work: Work };

// A job of `branch`, enqueued by `make` (which refuses what it can now) in a Draft transaction, as an operation: waited
// for unless `wait: false` (`pendingBuildJobs`: the jobs building the indexes its plan declared, for `pending`).
export async function job(
  { inDraft, work }: Pick<Uses, 'inDraft' | 'work'>,
  s: Scope,
  branch: string,
  op: Guarded,
  make: (ctx: Ctx) => Promise<Parameters<Ctx['enqueue']>[0] | undefined>, // nothing: no job
  o: Wait = {},
  pendingBuildJobs?: (plan: Plan) => Promise<string[]>,
) {
  const enqueued = async (ctx: Ctx) => {
    const e = await make(ctx);
    const id = e && (await ctx.enqueue(e));
    untouched(); // nothing changed yet: a refused job leaves the Draft's version
    return id;
  };
  const id = await inDraft(s, branch, op, enqueued, op === 'import'); // an import reserves the branch
  return work.operation(s, id, o, pendingBuildJobs);
}

// A migration is a job (features/migration/job.ts). A dry one is the same job, its rows dropped at the end. The result of
// either is its report (job.ts `report`); a save that changes nothing starts none, its report empty.
export async function migrating(
  engine: Uses,
  s: Scope,
  branch: string,
  op: 'migrate' | 'setSchema' | 'patchSchema',
  args: Args,
  o: SaveOptions = {},
  before?: (ctx: Ctx) => Promise<unknown>, // in the transaction that enqueues the job
) {
  const loss = o.dry ? undefined : o.allowLoss;
  const make = async (ctx: Ctx) => {
    await before?.(ctx);
    const e = await migrateJob(engine.schemas.refsOf, ctx, { ...args, cast: o.cast, loss, expect: o.expect });
    return e && { ...e, dry: !!o.dry };
  };
  const pendingBuildJobs = (plan: Plan) =>
    buildingJobs(
      engine.db,
      plan.targets.map((t: { uid: string }) => t.uid),
    );
  const run = await job(engine, s, branch, o.dry ? (`${op}(dry)` as const) : op, make, o, pendingBuildJobs);
  return run.job ? run : { ...run, result: { schemas: {}, ops: [], changed: [], failing: [], loss: [] } };
}

// A package into a Draft (import.ts); an apply's report is its result.
export const packaged = (engine: Uses, s: Scope, branch: string, args: Package, o: Wait) =>
  job(
    engine,
    s,
    branch,
    'import',
    (ctx) => admitImport(ctx, args),
    o,
    (plan) =>
      buildingJobs(
        engine.db,
        [...plan.staged, ...plan.targets].map((t: { uid: string }) => t.uid),
      ),
  );

// Built-ins of the Draft to the code's versions, in one write transaction: the missing ones are added (with the
// migration, under the guard of a definition's creation); the older ones are saved as documents in one migration, its
// step `<ref>@<version>` (several: joined by spaces; two branches upgraded apart hold the same step). No migration: no job,
// and nothing left (a retry of a completed upgrade too): done.
export async function upgrade(engine: Uses, s: Scope, branch: string, o: Wait = {}): Promise<Operation> {
  const shipped = Object.entries(engine.schemas.shipped);
  const had = await snapshot(engine.db, s, { branch, at: 'draft' }, (q, p) =>
    Promise.all(shipped.map(([id]) => getRow(q, p, CATALOG, id))),
  );
  const missing = shipped.flatMap(([id, doc], i) => (had[i] ? [] : [{ id, data: { schema: identify(doc) } }]));
  const add = async (ctx: Ctx) => {
    await admit(ctx.q, ctx.p.branch, 'createDefinition');
    await writeCatalog(ctx.q, ctx.p, missing);
  };
  const changed = (doc: object, i: number) => had[i] && version(had[i].data.schema) !== version(doc);
  const older = shipped.flatMap(([id, doc], i) =>
    changed(doc, i) ? [[id, identify(doc, had[i]!.data.schema, id)]] : [],
  );
  const documents = Object.fromEntries(older);
  const g = older.map(([id, doc]) => `${id}@${version(doc)}`).join(' ');
  if (older.length) return migrating(engine, s, branch, 'setSchema', { documents, g }, o, add);
  if (missing.length) await engine.inDraft(s, branch, 'createDefinition', add);
  else await transaction(engine.db, async () => undefined); // nothing left: a request id is still stored, a retry is done
  return { done: true };
}
