import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';
import { schemaEvents, type Migrating } from '../../migrations/index.ts';
import { ambiguous } from '../format.ts';
import { invalid, manifest, partOf, read } from './read-package.ts';

// The schemas staged at `start` verified (their `after` hooks) in the catalog as it now is; the file list counted.
export async function schemas(engine: Migrating, ctx: Ctx, job: Job) {
  ambiguous(engine.edges, await engine.schemas.tables(ctx.q, ctx.p));
  await schemaEvents(engine, ctx, job, [...job.plan.staged, ...job.plan.targets]);
  const listed = read(job.args.dir, partOf(manifest(job.args.dir, job.args.digest), 'files')).filter((f) =>
    job.plan.loaded.includes(f?.table),
  ).length;
  if (listed !== job.plan.files) {
    invalid(`files.ndjson lists ${listed} files of the rows loaded; the rows hold ${job.plan.files}`);
  }

  return null;
}
