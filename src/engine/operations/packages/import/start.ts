import type { Stored } from '../../../foundation/db/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';
import type { Kind } from '../../../runtime/generations/index.ts';
import { projectOf } from '../../../versioning/branches/index.ts';
import { BUILTIN, catalog, kindOf } from '../../../data/tables/index.ts';
import type { Migrating, Target } from '../../migrations/index.ts';
import { builtins, checked, match } from './catalog.ts';
import { complete, manifest, partOf, pieces, read } from './read-package.ts';
import { NONE, passesOf, reportPlan } from './plan.ts';
import { stageCatalog } from './staging.ts';
import type { Args, Matched, TableSets } from './types.ts';

// The package checked, its catalog matched and staged at G, the passes planned.
export async function start(engine: Migrating, migrate: Kind, ctx: Ctx, job: Job) {
  const a = job.args as Args;
  const m = manifest(a.dir, a.digest);
  const cat = (await catalog(ctx.q, ctx.p)).content;
  const project = await projectOf(ctx.q, job.branch);
  const lines = checked(read(a.dir, partOf(m, 'catalog')));
  const names = lines.filter((l) => l.kind === 'table').map((l) => l.name);
  complete(m, names);
  builtins(engine.schemas, lines, cat);
  const own = [...lines.filter((l) => l.kind === 'definition'), ...lines.filter((l) => l.kind === 'table')];
  const matched = await match(ctx.q, { branch: job.branch, project, cat }, own);
  const { docs, staged } = await stageCatalog(engine, ctx, matched);
  const mig = await migrationOf(migrate, ctx, job, docs);
  const drop = dropped(a, cat, matched);
  const report = reportPlan(matched, docs, mig.targets, drop);
  const chosen = (n: string) => a.rowsOf?.includes(n) ?? true;
  const sets = await tableSets(engine, ctx, names.filter(chosen), mig.targets);
  for (const t of sets.loaded) {
    report.rows[t.name] = { lines: pieces(m, t.name).reduce((n, p) => n + p.lines, 0), ...NONE };
  }

  const passes = passesOf(m, a, sets);
  const rowLines = Object.values(report.rows).reduce((n, r) => n + r.lines, 0); // read by `load`, then (at most) by `derive`
  return {
    ...mig,
    passes,
    project,
    staged,
    report,
    drop,
    remove: [],
    files: 0,
    loaded: sets.loaded.map((t) => t.name),
    total: 2 * rowLines,
  };
}

async function migrationOf(migrate: Kind, ctx: Ctx, job: Job, docs: Record<string, object>) {
  if (!Object.keys(docs).length) {
    return { targets: [] as Target[], ops: [] };
  }

  return migrate.start!(ctx, { ...job, args: { documents: docs, defer: true, cast: job.args.cast } });
}

// Mirror: the target's tables and definitions the package does not match, tables first (they use the definitions).
function dropped(a: Args, cat: Stored[], matched: Matched[]) {
  const onlyInTarget = (r: Stored) => a.mirror && !r.id.startsWith(BUILTIN) && !matched.some((x) => x.uid === r.uid);
  const only = cat.filter(onlyInTarget).map((r) => r.id);
  return [...only.filter((n) => kindOf(n) === 'table'), ...only.filter((n) => kindOf(n) === 'def')];
}

async function tableSets(engine: Migrating, ctx: Ctx, chosen: string[], targets: Target[]): Promise<TableSets> {
  const ts = await engine.schemas.tables(ctx.q, ctx.p);
  const at = (name: string) => ({ tbl: ts.find((t) => t.name === name)!.uid, name });
  const loaded = chosen.map(at);
  const migrated = targets.filter((t) => kindOf(t.name) === 'table').map((t) => ({ tbl: t.uid, name: t.name }));
  const fresh = loaded.filter((t) => !migrated.some((x) => x.tbl === t.tbl));
  const written = [...new Map([...loaded, ...migrated].map((t) => [t.tbl, t])).values()];
  return { loaded, migrated, fresh, written };
}
