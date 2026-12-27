import type { At, MergeOptions, Operation } from '../../foundation/types/types.ts';
import type { Point, Scope } from '../../foundation/db/index.ts';
import { admitted } from '../../runtime/draft-guard/index.ts';
import type { Ctx } from '../../runtime/plugin-host/index.ts';
import { noted, pending } from '../../versioning/calls/index.ts';
import { setMigratedTables, sourcePoint } from '../../versioning/branches/index.ts';
import { CATALOG } from '../../versioning/versions/index.ts';
import { claimMigration } from '../migrations/index.ts';
import { changeSets } from '../partial/index.ts';
import { plan } from './plan/plan.ts';
import type { Write } from './plan/planning.ts';
import { rulesOf, treesOf } from './rules.ts';
import { migratedTables, refuseHeldIds, refuseIdsHeldTwice, refuseUnfitRows, verifyEvents } from './write/checks.ts';
import { writeRows } from './write/rows.ts';
import { writeTables } from './write/tables.ts';
import { fromDraft, type Request, type Uses, type Writing } from './write/writing.ts';
import { recordMerged } from './store/history.ts';

// Admitted under the target's lock (guard table); a source Draft is locked and admitted too, so the plan reads it as one
// state. It finishes in the call (no job); the index builds of the tables it changed are `pending`.
export async function merge(
  engine: Uses,
  s: Scope,
  sides: { branch: string; from: At },
  opts: MergeOptions,
): Promise<Operation<{ changes: number }>> {
  const req: Request = { s, ...sides, opts };
  return engine.inDraft(s, req.branch, 'merge', (ctx) => mergeInto(engine, ctx, req), true);
}

async function mergeInto(engine: Uses, ctx: Ctx, req: Request) {
  const theirs = await sourceOf(ctx, req);
  const trees = await treesOf(engine, ctx, theirs);
  const { writes, mine } = await plan(ctx.q, { ours: ctx.p, theirs }, req.opts, rulesOf(engine, trees));
  await refuseHeldIds(ctx, writes);
  await claimSchemaChanges(ctx, writes);
  const m: Writing = { engine, ctx, req, events: [] };
  const schemas = await writeTables(
    m,
    writes.filter((w) => w.tbl === CATALOG),
    trees.before,
  );
  refuseUnfitRows(writes, mine, schemas);
  await recordMerged(ctx.q, ctx.p, theirs, !req.opts.select && !fromDraft(req.from));
  await writeRows(
    m,
    writes.filter((w) => w.tbl !== CATALOG),
    schemas,
  );
  await verifyEvents(m, req.opts);
  await (await changeSets(ctx.q, ctx.p)).prune();
  await refuseIdsHeldTwice(ctx, writes, schemas);
  const resolved = req.opts.resolve?.length ?? 0;
  noted('merge', () => ({ branch: ctx.p.branch, from: theirs, changes: writes.length, resolved }));
  return { done: true, result: { changes: writes.length }, ...pending() };
}

async function sourceOf(ctx: Ctx, req: Request): Promise<Point> {
  if (fromDraft(req.from)) {
    await admitted(ctx.q, req.s, req.from.branch, 'merge', true);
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
