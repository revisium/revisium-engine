import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Job, Pass } from '../../../runtime/jobs/index.ts';
import { UUID } from '../../../data/reads/store/reads.ts';
import type { Migrating } from '../../migrations/index.ts';
import { assetsIn } from '../format.ts';
import { loadPiece } from '../store/load.ts';
import { derived } from './catalog.ts';
import { invalid, read } from './package.ts';
import type { Part } from './types.ts';

type Lines = ReturnType<typeof read>;

// One piece: inserted raw at G under derived uids (bulk: the step writes no other row) (data as read: references are
// names until `encode`). Dates: an import keeps both; an apply keeps the row's own `created` when it has one and takes
// the time of the apply as `updated`.
export async function load(engine: Migrating, ctx: Ctx, job: Job, pass: Pass) {
  const part: Part = pass.part;
  const rows = read(job.args.dir, part);
  const out = toLoad(job, pass, rows);
  await loadPiece(ctx.q, job, { tbl: pass.tbl, rows: out }, !!job.args.exact).catch((e) =>
    e.code === '23505'
      ? invalid(`${part.path}: a uid or an id is given twice in the package`, [{ table: pass.name }])
      : Promise.reject(e),
  );
  const t = (await ctx.tables()).find((x) => x.uid === pass.tbl)!;
  job.plan.files += rows.reduce((n, r) => n + assetsIn(engine.plugins, t.nodes, r.data).length, 0);
  job.scanned += rows.length;
  return null;
}

function toLoad(job: Job, pass: Pass, rows: Lines) {
  const part: Part = pass.part;
  const uids = new Set<string>();
  return rows.map((r, i) => {
    if (!wellFormed(r)) {
      invalid(`${part.path} line ${i + 1}: a row needs a lowercase uid, an id, data and both dates`, [
        { table: pass.name },
      ]);
    }

    const uid = derived(job.plan.project, r.uid);
    if (uids.has(uid)) {
      invalid(`${part.path} line ${i + 1}: uid ${r.uid} is given twice`, [{ table: pass.name, id: r.id }]);
    }

    uids.add(uid);
    return { uid, id: r.id, data: r.data, c: r.createdAt, u: r.updatedAt };
  });
}

const wellFormed = (r: Lines[number]) =>
  r &&
  UUID.test(r.uid) &&
  typeof r.id === 'string' &&
  r.data &&
  typeof r.data === 'object' &&
  typeof r.createdAt === 'string' &&
  typeof r.updatedAt === 'string';
