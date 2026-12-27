// Import and apply: a package into the Draft of a branch, as one job of kind `import`
// (generations). `import` takes an empty project and keeps every date (`exact`); `apply` takes one with content. The job:
// `start` (the package complete, the catalog matched and staged at G, changed documents through the document front and
// `migrate`) → `load` per piece (raw, at G) → `reconcile` per table (an apply: adoption by id, refusals, the mirror's
// rows) → `encode` per table (names → uids) → `unstage` (rows equal to the Draft's leave) → `transform` (rows only the
// target has take a changed schema) → `schemas` (their `after` hooks) → `derive` (the write path, `restore`) → `remove`
// (mirror) → `drain` → `unstage` again → `report`; then the switch. Writes without hooks happen only at G, before `derive`.
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';
import type { Kind, Row } from '../../../runtime/generations/index.ts';
import { rowsAt } from '../../../versioning/versions/index.ts';
import { declareTargets, type Migrating } from '../../migrations/index.ts';
import { AS_STORED, atG } from '../store/staged.ts';
import { load } from './load.ts';
import { reconcile } from './reconcile.ts';
import { report } from './report.ts';
import { encode, remove, unstage } from './rows.ts';
import { schemas } from './schemas.ts';
import { start } from './start.ts';

export function importer(engine: Migrating, migrate: Kind): Kind {
  return {
    start: (ctx, job) => start(engine, migrate, ctx, job),
    steps: {
      load: (ctx, job, pass) => load(engine, ctx, job, pass),
      reconcile,
      encode: (ctx, job, pass) => encode(engine, ctx, job, pass),
      unstage,
      schemas: (ctx, job) => schemas(engine, ctx, job),
      remove: (ctx, job) => remove(engine, ctx, job),
      report,
    },
    copy: (job, tbl) => ({ ...AS_STORED, ...migrate.copy!(job, tbl), fresh: true, changed: false }), // only rows the package did not bring
    lost: migrate.lost,
    counted: migrate.counted,
    transformed: migrate.transformed, // a changed document's casts and losses
    match: atG, // derive: the rows at G
    only: true,
    every: true,
    keep: (job) => !!job.args.exact,
    event: packageRows,
    // A changed document leaves the Draft holding a migration.
    async switched(q, job) {
      if (job.plan.targets.length) {
        await migrate.switched!(q, job);
      }
    },
    declare: (q, job) => declareTargets(engine, q, job, [...job.plan.staged, ...job.plan.targets]),
    result: (job) => (job.args.exact ? undefined : job.plan.report), // an apply's report
  };
}

// Rows of a package: the files plugin restores them; references compare with the rows as in the Draft.
async function packageRows(ctx: Ctx, job: Job, rows: Row[]) {
  const before = await rowsAt(
    ctx.q,
    { branch: job.branch, rev: job.base },
    rows.map((r) => r.uid),
  );
  return { restore: true, before: [...before.entries()].flatMap(([uid, r]) => (r.id === null ? [] : [{ uid, ...r }])) };
}
