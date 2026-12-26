// A migration: a front turns the client's input into a plan, a job runs it (jobs/generation.ts).
// Front (ops): features/schema/ops.ts. The job (`migrate`): plugins `prepare` the schemas, every table's rows
// transformed in chunks of one jsonb statement (transform.ts), then re-prepared and validated; a preview is the
// same job, dry, with its counts and refusals.
import { isDeepStrictEqual as same } from 'node:util';
import {
  EngineError,
  type LogEntry,
  type LogOp,
  type Op,
  type MigrateResult,
  type SchemaPatch,
} from '../../foundation/types/types.ts';
import type pg from 'pg';
import { BUILTIN, catalog, expectVersion, kindOf, writeCatalog, type Schemas } from '../../data/tables/catalog.ts';
import { registerIndexes, specsOfTable } from '../../data/indexes/index.ts';
import { EMPTY, FIRST_N, patch } from '../../foundation/kit/data.ts';
import { documentFront, documentsFront } from './document.ts';
import { plan, type Front, type Target } from './ops.ts';
import type { Job, Kind } from '../../runtime/jobs/jobs.ts';
import type { Ctx, Plugin, Enqueue } from '../../runtime/plugin-host/plugin.ts';
import { transaction } from '../../foundation/db/store/tx.ts';
import type { Point, Q, Stored } from '../../foundation/db/store.ts';
import type { Edges } from '../../data/refs/edges.ts';
import { convert } from '../../data/refs/convert.ts';
import type { WritePath } from '../../data/rows/write.ts';
import { ID, atNode, nodes, ordered, type Node, type Refs } from '../../foundation/schema-model/tree.ts';
import { projected } from '../../foundation/schema-model/stored.ts';
import { migrationCopy, transform } from './store/transform.ts';
import { holdMigration, takeMigration } from '../../versioning/branches/store/branches.ts';
import { CATALOG, getRow, logLoss } from '../../versioning/versions/store/versions.ts';
import { noted } from '../../versioning/calls/store/requests.ts';
import { castFailed } from '../../runtime/generations/generation.ts';

// The one way a step reaches the log: the catalog row of table or definition `name` (data = schema and log) gets the
// step's schema and the entry appended (ops without table names: the entry belongs to its row). A save that runs no
// job calls it too.
async function logStep(q: Q, p: Point, name: string, schema: object, entry: LogEntry) {
  const r = await getRow(q, p, CATALOG, name, true);
  const ops = entry.ops.map(
    ({ table: _, definition: __, ...o }: LogOp & { table?: string; definition?: string }) => o as LogOp,
  );
  await writeCatalog(q, p, [{ id: name, data: { schema, log: [...(r?.data.log ?? []), { ...entry, ops }] } }]);
}

// Marker ops of a step: a node (by use site and x-id) that gains or loses a derived keyword (`was` = the kind's use frozen).
const site = (n: Node) => [...(n.site ?? []), n.schema[ID]].join('/');
function marked(keywords: string[], was: Node[], now: Node[]): LogOp[] {
  const old = new Map(was.map((n) => [site(n), n]));
  const toggled = (n: Node, k: string) => k in n.schema !== k in old.get(site(n))!.schema;
  const keptField = (n: Node) => n.path && old.has(site(n));
  return now.filter(keptField).flatMap((n) =>
    keywords
      .filter((k) => toggled(n, k))
      .map((k): LogOp => ({
        op: 'derived',
        id: n.schema[ID],
        path: n.path!,
        on: k in n.schema,
        ...(k in n.schema ? {} : { was: old.get(site(n))!.use }),
      })),
  );
}

// Takes the Draft for a migration (a merge that changes a schema; the branch row is locked): refused when it holds one.
export async function claimMigration(c: Q, branch: number) {
  const { rowCount } = await takeMigration(c, branch);
  if (!rowCount)
    throw new EngineError('migration_pending', 'the Draft already holds a migration; commit or revert it first');
}

// The input of a migration job: ops, or a document (whole or as a patch) of table or definition `name` (a document save,
// which may continue the Draft's migration).
export type Args = {
  ops?: Op[];
  name?: string;
  document?: object;
  patch?: SchemaPatch[];
  documents?: Record<string, object>;
  cast?: 'lenient';
  loss?: boolean;
  expect?: string;
  g?: string;
  defer?: boolean;
}; // expect: the document's version; g: an upgrade's step (its documents: built-ins); defer: schema events later (an apply)
type RefsOf = (cat: Stored[]) => Refs;
export type Uses = { db: pg.Pool; plugins: Plugin[]; schemas: Schemas; edges: Edges; path: WritePath };

function frontOf(a: Args, refsFrom: RefsOf): Front {
  if (a.documents) return documentsFront(a.documents, refsFrom);
  if (a.name === undefined) return (cat) => ({ ops: a.ops!, targets: plan(cat, a.ops!, refsFrom) });
  const documentOf = a.patch ? (draft: object) => patch(draft, a.patch!) : () => a.document!;
  const name = a.name;
  const front = documentFront(name, documentOf, refsFrom);
  // The expected version is checked when the save is enqueued and again when its job starts (a save queued meanwhile)
  return (cat) => {
    expectVersion(cat, name, a.expect);
    return front(cat);
  };
}

// The client's schemas of a job's input with their member order written out (the job reads its input back from jsonb).
const withOrder = (a: Args): Args => ({
  ...a,
  document: a.document && ordered(a.document),
  patch: a.patch?.map((o) => (atNode(o.path) ? { ...o, value: ordered(o.value) } : o)),
  ops: a.ops?.map((o) => (o.op === 'add' ? { ...o, schema: ordered(o.schema) } : o)),
  documents: a.documents && Object.fromEntries(Object.entries(a.documents).map(([k, d]) => [k, ordered(d)])),
});

// A migration job (the guard table refuses one while the Draft holds a migration, a document save continues it), refused
// now when the front refuses the input against the Draft as it is now. The job runs the front again when it starts.
// Nothing to change (no ops, a document as stored): no job.
export async function migrateJob(refsFrom: RefsOf, ctx: Ctx, args: Args): Promise<Enqueue | undefined> {
  const { ops, targets } = frontOf(args, refsFrom)((await catalog(ctx.q, ctx.p)).content);
  if (!targets.length) return undefined;
  noted('schema', () => ({ branch: ctx.p.branch, tables: targets.map((t) => t.uid), ops: ops.length }));
  const changesBuiltIn = targets.some((t) => t.name.startsWith(BUILTIN)) && !args.g;
  if (changesBuiltIn) throw new EngineError('unsupported', 'a built-in changes by upgrade only');
  return { kind: args.g ? 'upgrade' : 'migrate', tables: targets.map((t) => t.uid), args: withOrder(args) };
}

// The schema events of a step's targets (`after` hooks verify them): trees as staged at G, `was` as at the Draft.
export async function schemaEvents(
  engine: Pick<Uses, 'schemas' | 'path'>,
  ctx: Ctx,
  job: Job,
  targets: { name: string; uid: string; schema: object; ops?: LogOp[] }[],
) {
  const was = await engine.schemas.tables(ctx.q, { branch: job.branch, rev: job.base });
  const now = await engine.schemas.tables(ctx.q, ctx.p);
  const refs = await engine.schemas.refsAt(ctx.q, ctx.p);
  const definitionTree = (schema: object, name: string) => {
    const tree = engine.schemas.treeOf(schema, refs, undefined, name);
    return { schema: tree.resolved, nodes: tree.nodes };
  };
  for (const t of targets) {
    const tree = now.find((x) => x.uid === t.uid) ?? definitionTree(t.schema, t.name);
    await engine.path.around(
      ctx,
      {
        kind: 'schema',
        table: t.name,
        schema: tree.schema,
        nodes: tree.nodes,
        ops: t.ops as Op[],
        was: was.find((x) => x.uid === t.uid)?.nodes,
      },
      async () => {},
    );
  }
}

// After the sweep (a kind's `declare`): the indexes of the tables among `targets` as at G registered with an index job
// of the branch; the job builds them.
export async function declareTargets(
  engine: Pick<Uses, 'db' | 'schemas' | 'edges'>,
  q: Q,
  job: Job,
  targets: { uid: string }[],
) {
  const uids = new Set(targets.map((t) => t.uid));
  for (const t of await engine.schemas.tables(q, { branch: job.branch, rev: job.seq! }))
    if (uids.has(t.uid))
      await transaction(engine.db, (c) => registerIndexes(c, job.branch, t.uid, specsOfTable(engine.edges, t.schema)));
}

// A migration as a job. Start: target schemas prepared by plugins, compiled, staged at G, then their schema events.
// Pass 1 transforms every table's Draft rows in SQL (casts checked per chunk; stored references converted per field where
// a field becomes or stops being one: features/refs/convert.ts); pass 2 sends every row through the
// plugins and validation (so a formula reads transformed rows of other tables; every row reaches the hooks, e.g. a link
// declared on an existing field is checked). A preview (dry) counts rows changed per op and lists refusals instead.
type Tree = { nodes: Node[] };

// An added system field (or projection-only parent) has nothing to store: its op leaves the rows' list, in place (a
// table's logged ops are the same list), so neither the job nor a merge's replay writes a value for it.
function dropUnstoredAdds(targets: Target[], trees: Tree[]) {
  for (const [i, t] of targets.entries())
    for (let k = t.rows.length - 1; k >= 0; k--) {
      const o = t.rows[k];
      const unstored =
        o.op === 'add' &&
        projected(
          trees[i].nodes,
          trees[i].nodes.find((n) => same(n.path, o.path)),
        );
      if (!unstored) continue;
      t.rows.splice(k, 1);
      t.src.splice(k, 1);
    }
}

// A lenient cast stores its resolved `else`: the node's default when it has the new type, else the type's empty value.
function resolveLenientElse(targets: Target[], trees: Tree[]) {
  for (const [i, t] of targets.entries())
    for (const o of [...t.ops, ...t.rows]) {
      const unresolved = o.op === 'cast' && !('else' in o);
      if (!unresolved) continue;
      const fallback = trees[i].nodes.find((n) => n.schema[ID] === o.id)?.schema.default;
      o.else = typeof fallback === o.to ? fallback : EMPTY[o.to];
    }
}

export const migrate = (engine: Uses): Kind => ({
  async start(ctx, job) {
    const cat = (await catalog(ctx.q, ctx.p)).content;
    const { ops, targets } = frontOf(job.args, engine.schemas.refsOf)(cat);
    const was = await engine.schemas.tables(ctx.q, ctx.p);
    const before = (t: Target) => was.find((x) => x.uid === t.uid)?.nodes;
    for (const t of targets)
      t.schema = (
        await engine.path.prepare(ctx, {
          kind: 'schema' as const,
          table: t.name,
          schema: t.schema,
          nodes: nodes(t.schema),
          ops: t.ops as Op[],
          was: before(t) ?? nodes(cat.find((r) => r.uid === t.uid)!.data.schema),
        })
      ).schema;
    const refs = engine.schemas.refsOf([
      ...cat,
      ...targets.map((t) => ({ id: t.name, data: { schema: t.schema } }) as Stored),
    ]);
    const trees = targets.map((t) =>
      engine.schemas.treeOf(t.schema, refs, undefined, kindOf(t.name) === 'def' ? t.name : undefined),
    );
    dropUnstoredAdds(targets, trees);
    const marks = targets.map((t, i) =>
      kindOf(t.name) === 'table'
        ? marked(
            engine.plugins.filter((p) => p.derived).map((p) => p.keyword),
            before(t)!,
            trees[i].nodes,
          )
        : [],
    );
    for (const [i, t] of targets.entries())
      if (kindOf(t.name) === 'table') {
        // conversions, then markers (a loss source, counted apart in a preview)
        const conversions = await convert(engine.edges, ctx, before(t)!, trees[i].nodes, t.rows);
        t.rows.push(...conversions, ...marks[i]);
        t.src.push(...conversions.map(() => -1), ...marks[i].map(() => ops.length));
      }
    if (job.args.cast === 'lenient') resolveLenientElse(targets, trees);
    for (const t of targets)
      await logStep(ctx.q, ctx.p, t.name, t.schema, { g: job.args.g ?? String(job.seq), ops: t.ops });
    if (!job.args.defer) await schemaEvents(engine, ctx, job, targets);
    const tables = targets.filter((t) => kindOf(t.name) === 'table').map((t) => ({ tbl: t.uid, name: t.name }));
    const passes = [
      ...tables.map((t) => ({ ...t, step: 'transform' as const })),
      ...tables.map((t) => ({ ...t, step: 'derive' as const })),
    ];
    return { targets, ops, changed: [...ops, ...ops, null].map(() => 0), failing: [], passes }; // changed: per op, then loss per op and of markers
  },

  // The jsonb transform of a table's rows, counting per input op the rows it changes (the report).
  copy(job, tbl) {
    const t = (job.plan.targets as Target[]).find((x) => x.uid === tbl);
    if (!t?.rows.length) return { joins: '', out: 's.data', bad: [], changed: true };
    return { ...migrationCopy(transform(t.rows, '$4'), t.src, job.plan.ops.length), changed: true };
  },

  // Values a step erases from pending rows (a version written in this Draft): refused without the caller's consent
  // (data_loss); with it, the rows are counted once per table (written into the step's entry at the switch).
  lost(job, tbl, name, ids) {
    const nothingToRecord = ids.length === 0 || job.dry;
    if (nothingToRecord) return;
    if (!job.args.loss)
      throw new EngineError(
        'data_loss',
        `the step erases values of rows edited in this Draft: ${ids.slice(0, FIRST_N).join(', ')}; save with { allowLoss: true } to accept`,
        ids.slice(0, FIRST_N).map((id) => ({ table: name, id })),
      );
    job.plan.loss = { ...job.plan.loss, [tbl]: [...new Set([...(job.plan.loss?.[tbl] ?? []), ...ids])] };
  },

  // A transform page's counts added up: rows changed per input op, then rows lost per op and by the markers.
  counted(job, counts) {
    job.plan.changed = job.plan.changed.map((x: number, i: number) => x + counts[i]);
  },

  // Values a cast cannot take are listed over every table first (the transform passes), then refuse the job (a preview keeps the list).
  transformed(job) {
    const rows = (job.plan.failing ?? []).slice(0, FIRST_N);
    const refused = rows.length > 0 && !job.dry;
    if (refused) throw castFailed(rows);
  },

  every: true,

  // The Draft holds a migration now (a document save joins the one it held); a save that changes nothing holds none.
  async switched(q, job) {
    if (job.plan.targets.length)
      await holdMigration(
        q,
        job.branch,
        job.args.name !== undefined,
        job.plan.targets.map((t: Target) => t.uid),
      );
    for (const [tbl, ids] of Object.entries(job.plan.loss ?? {}) as [string, string[]][])
      // consented loss: distinct rows, in the step's entry
      await logLoss(q, tbl, job.branch, ids.length, job.seq);
  },

  declare: (q: Q, job) => declareTargets(engine, q, job, job.plan.targets),
  result: (job) => report(job.plan),
});

// A migration's report (types.ts MigrateResult), a dry run's and a real one's alike: the target schemas, its ops, rows
// changed per op, rows refusing it (a real run: none, it refuses), and rows lost per op (then the markers' when any).
function report(made: Job['plan']): MigrateResult {
  const n = made.ops.length;
  return {
    schemas: Object.fromEntries(made.targets.map((t: Target) => [t.name, t.schema])),
    ops: made.ops,
    changed: made.changed.slice(0, n),
    failing: made.failing ?? [],
    loss: [...made.changed.slice(n, 2 * n), ...(made.changed[2 * n] ? [made.changed[2 * n]] : [])],
  };
}
