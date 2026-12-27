import { isDeepStrictEqual as same } from 'node:util';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Job, Pass } from '../../../runtime/jobs/index.ts';
import { from } from '../../../runtime/generations/index.ts';
import { encodeNames } from '../../../data/refs/encode.ts';
import type { Migrating } from '../../migrations/index.ts';
import { encodePage, unstageEqual, writeEncoded } from '../store/staged.ts';
import { moveEntry } from './staging.ts';

// Names → uids against the generation, written back in place (the raw rows of the package only, so far).
export async function encode(engine: Migrating, ctx: Ctx, job: Job, pass: Pass) {
  const t = (await ctx.tables()).find((x) => x.uid === pass.tbl)!;
  if (!engine.edges.edgesOf(t.nodes).length) {
    return null;
  }

  const rows = await encodePage(ctx.q, job, pass.tbl, from(job));
  const [{ rows: out }] = await encodeNames(engine.edges, ctx, [{ t, rows }]);
  const changed = out.filter((r, i) => !same(r.data, rows[i].data));
  if (changed.length) {
    await writeEncoded(
      ctx.q,
      job,
      changed.map((r) => ({ uid: r.uid, data: r.data })),
    );
  }

  return rows.length ? rows.at(-1).id : null;
}

// Versions at G equal (id, data, note) to the row's version in the Draft leave: no change, no trace. One table, or all.
export async function unstage(ctx: Ctx, job: Job, pass: Pass) {
  await unstageEqual(ctx.q, job, pass.tbl || null);
  return null;
}

// Mirror: the rows planned, all staged, then all verified; then the tables and definitions only the target has.
export async function remove(engine: Migrating, ctx: Ctx, job: Job) {
  await engine.path.write(
    ctx,
    job.plan.remove.map((r: any) => ({ name: r.table, gone: [r] })),
  );
  for (const name of job.plan.drop as string[]) {
    await moveEntry(engine, ctx, name, null);
  }

  return null;
}
