import { EngineError, type At, type MergeOptions, type Operation } from '../../foundation/types/index.ts';
import type { Point, Scope } from '../../foundation/db/index.ts';
import { admittedExclusively, type InDraft } from '../../runtime/draft-states/index.ts';
import type { Ctx, Plugin } from '../../runtime/plugin-host/index.ts';
import type { Schemas } from '../../data/tables/index.ts';
import type { Edges } from '../../data/refs/index.ts';
import type { WritePath } from '../../data/rows/index.ts';
import { noted, pending } from '../../versioning/call-context/index.ts';
import { setMigratedTables, sourcePoint } from '../../versioning/branches/index.ts';
import { CATALOG } from '../../versioning/versions/index.ts';
import { claimMigration } from '../migrations/index.ts';
import { changeSets } from '../partial/index.ts';
import { plan } from './plan/plan.ts';
import type { Write } from './plan/state.ts';
import { rulesOf, treesOf } from './schema-rules.ts';
import { migratedTables, refuseHeldIds, refuseIdsHeldTwice, refuseUnfitRows, verifyEvents } from './write/checks.ts';
import { writeRows } from './write/rows.ts';
import { writeTables } from './write/tables.ts';
import type { Writing } from './write/state.ts';
import { recordMerged } from './store/history.ts';

type Uses = { plugins: Plugin[]; schemas: Schemas; edges: Edges; path: WritePath; inDraftExclusively: InDraft };

// A merge of `from` into the Draft of `branch`; `from` is a copy of the caller's value as it was when the merge was
// called, so admission, the source point and the record agree.
type Request = { s: Scope; branch: string; from: At; opts: MergeOptions };

// Admitted under the target's lock (guard table); a source Draft is locked and admitted too, so the plan reads it as one
// state. It finishes in the call (no job); the index builds of the tables it changed are `pending`.
export async function merge(
  engine: Uses,
  s: Scope,
  sides: { branch: string; from: At },
  opts: MergeOptions,
): Promise<Operation<{ changes: number }>> {
  const req: Request = { s, branch: sides.branch, from: { ...sides.from }, opts };
  return engine.inDraftExclusively(s, req.branch, 'merge', (ctx) => mergeInto(engine, ctx, req));
}

async function mergeInto(engine: Uses, ctx: Ctx, req: Request) {
  const theirs = await sourceOf(ctx, req);
  const trees = await treesOf(engine.schemas, ctx, theirs);
  const { writes, mine } = await plan(ctx.q, { ours: ctx.p, theirs }, req.opts, rulesOf(engine, trees));
  await refuseHeldIds(ctx, writes);
  await claimSchemaChanges(ctx, writes);
  const m: Writing = { path: engine.path, ctx, events: [] };
  const catalogWrites = writes.filter((w) => w.tbl === CATALOG);
  const schemas = await writeTables(m, engine.schemas, catalogWrites, trees.before);
  refuseUnfitRows(writes, mine, schemas);
  await recordMerged(ctx.q, ctx.p, theirs, !req.opts.select && !isDraft(req.from));
  const rowWrites = writes.filter((w) => w.tbl !== CATALOG);
  await writeRows(m, rowWrites, schemas, (table) => tableMissing(req, table));
  await verifyEvents(m, !!req.opts.select);
  await (await changeSets(ctx.q, ctx.p)).prune();
  await refuseIdsHeldTwice(ctx, writes, schemas);
  const resolved = req.opts.resolve?.length ?? 0;
  noted('merge', () => ({ branch: ctx.p.branch, from: theirs, changes: writes.length, resolved }));
  return { done: true, result: { changes: writes.length }, ...pending() };
}

async function sourceOf(ctx: Ctx, req: Request): Promise<Point> {
  if (isDraft(req.from)) {
    await admittedExclusively(ctx.q, req.s, req.from.branch, 'merge');
  }

  return sourcePoint(ctx.q, req.s, req.from);
}

// A changed schema of an existing table or definition is the Draft's one migration.
async function claimSchemaChanges(ctx: Ctx, writes: Write[]): Promise<void> {
  const migrated = migratedTables(writes);
  if (migrated.length) {
    await claimMigration(ctx.q, ctx.p.branch);
    await setMigratedTables(ctx.q, ctx.p.branch, migrated);
  }
}

// Rows into a table the target lacks: the selection left it out, or the sides conflict.
const tableMissing = (req: Request, table: string) =>
  new EngineError(req.opts.select ? 'incomplete_selection' : 'merge_conflict', `table missing in ${req.branch}`, [
    { table },
  ]);

// A source Draft is admitted too and never makes the merge whole.
const isDraft = (from: At): from is { branch: string; at: 'draft' } => 'at' in from && from.at === 'draft';
