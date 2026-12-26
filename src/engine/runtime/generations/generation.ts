// A job's generation: a job builds the next generation of a branch's Draft under a fresh number G above the
// Draft number D, in the same branch: readers and writers of the Draft at D never see it (visible() hides versions above
// the reader's revision). Rows written at D meanwhile are recorded by a trigger (`dirty`) and replayed at G through the
// write pipeline. The switch, `update branch set draft = G` under the fence, waits for the writers in flight and replays
// the last few rows; a sweep then folds the rows left at D into G, and the Draft is ordinary again. A failed, cancelled or
// dry job deletes its rows at G. What a kind refuses or counts is its own (contract/jobs.ts hooks).
import pg from 'pg';
import { EngineError, type Select } from '../../foundation/types/types.ts';
import type { Ctx, CtxOf, Found } from '../plugin-host/plugin.ts';
import type { Storage } from '../plugin-host/storage.ts';
import type { Job, Kind, Pass, Row } from '../jobs/jobs.ts';
import type { Put, Q } from '../../foundation/db/store.ts';
import { freshStatistics, releaseSavepoint, rollbackToSavepoint, savepoint } from '../../foundation/db/store/tx.ts';
import { sweptDone, saveJob } from '../jobs/store/jobs.ts';
import { noted } from '../../versioning/calls/store/requests.ts';
import { switchDraft } from '../../versioning/branches/store/branches.ts';
import {
  copyPage,
  copyRows,
  derivePage,
  dirtyCount,
  drop,
  estimate,
  fold,
  foldDown,
  forgetDirty,
  freeIds,
  generationOf,
  keepTimes,
  nextGeneration,
  requeueDirty,
  takeDirty,
} from './store/generation.ts';
import { JOB_CHUNK, SWEEP, advance as nextPage, type Group } from './store/chunks.ts';
import { CATALOG, fence, rowsAt } from '../../versioning/versions/store/versions.ts';
import { FIRST_N } from '../../foundation/kit/data.ts';

// Rows left to replay under the fence; the larger bound after DRAINS stalled replays.
const SWITCH_AT = 200;
const SWITCH_MAX = 5000;
const DRAINS = 20;
// How long a step waits for the writers in flight.
export const SHORT = '50ms';
export const LONG = '1s';
const CAP = 100;

// Values a migration's cast cannot take, written before the job (its transform passes) or while it ran (a replay).
export const castFailed = (rows: Select[]) =>
  new EngineError('cast_failed', `values cannot be cast in rows: ${rows.map((r) => r.id).join(', ')}`, rows);

const terminal = (j: Job) => (!j.error ? 'done' : j.error.code === 'cancelled' ? 'cancelled' : 'failed');

// What the composition root hands the generation: contexts at a point and the write path (features/rows/write.ts).
export type Path = {
  ctxOf: CtxOf;
  storages: Storage[]; // owners told of a switch and a cleanup (contract/storage.ts)
  path: {
    replace(
      ctx: Ctx,
      parts: { name: string; was: Found[]; out: (Put | null)[] }[],
      o: { all?: boolean; staged?: boolean; bad?: Select[]; event?: object },
    ): Promise<number>;
    write(ctx: Ctx, parts: { name: string; gone: Found[] }[]): Promise<number>;
  };
  // A revert's cleanup: the indexes of the tables it removed, dropped on pool `db` outside a transaction.
  dropOrphanIndexes(db: pg.Pool, tables: string[]): Promise<void>;
};
// A step of a job in state new, run, sweep or clean, in the worker's transaction; a function returned runs after its commit.
export type GenerationStep = (c: pg.PoolClient, j: Job) => Promise<(() => Promise<void>) | void>;

// The steps of a job's generation, by its state.
export function generation(
  db: pg.Pool,
  { ctxOf, path, storages, dropOrphanIndexes }: Path,
  kinds: Record<string, Kind>,
): Record<string, GenerationStep> {
  const at = (q: Q, j: Job) => ctxOf(q, { branch: j.branch, rev: j.seq! }, { id: j.id, kind: j.kind, args: j.args });

  // Waits for the writers in flight (later ones are recorded), takes G and lets the kind stage its schemas and plan.
  async function start(c: pg.PoolClient, job: Job) {
    await freshStatistics(c);
    await fence(c, job.branch, SHORT);
    const b = await nextGeneration(c, job.branch);
    Object.assign(job, { base: b.draft, seq: b.g });
    job.plan = await kinds[job.kind].start!(at(c, job), job);
    Object.assign(job, { state: 'run', pass: 0, cursor: null, total: await expected(c, job) });
    await saveJob(c, job);
  }

  // What its passes will read: the Draft rows of each table (estimated; `start` refreshed the statistics), the matching ones
  // only for a kind that reads only those; plus what the kind counts itself (plan.total: an import's lines).
  async function expected(q: Q, job: Job) {
    const kind = kinds[job.kind];
    const scans = job.plan.passes.filter((p) => p.step === 'transform' || p.step === 'derive');
    let total = job.plan.total ?? 0;
    for (const p of scans)
      total += await estimate(q, job, p.tbl, kind.only && p.step === 'derive' ? kind.match!(job) : undefined);
    return total;
  }

  // The passes in order, then replays until few rows are left, then the switch.
  async function advance(c: pg.PoolClient, job: Job) {
    const ctx = at(c, job);
    const pass = job.plan.passes[job.pass];
    if (kinds[job.kind].keep?.(job)) await keepTimes(c);
    if (pass) await scan(ctx, job, pass);
    else if ((await dirtyCount(c, job.id)) > bound(job)) await replayChunk(ctx, job);
    else await cutover(ctx, job);
    await saveJob(c, job);
  }

  // A replay that leaves no fewer rows waiting than the one before is a stall: writers outpace it.
  async function replayChunk(ctx: Ctx, job: Job) {
    await drain(ctx, job, JOB_CHUNK, false);
    const left = await dirtyCount(ctx.q, job.id);
    const stalled = left >= (job.plan.left ?? Infinity);
    Object.assign(job.plan, { left, drains: (job.plan.drains ?? 0) + (stalled ? 1 : 0) });
  }

  const converging = (job: Job) => (job.plan.drains ?? 0) < DRAINS;
  const bound = (job: Job) => (converging(job) ? SWITCH_AT : SWITCH_MAX);

  async function scan(ctx: Ctx, job: Job, pass: Pass) {
    const last = await passStep(ctx, job, pass);
    Object.assign(job, last === null ? { pass: job.pass + 1, cursor: null } : { cursor: last });
    const transformsDone = pass.step === 'transform' && job.plan.passes[job.pass]?.step !== 'transform';
    if (transformsDone) kinds[job.kind].transformed?.(job);
  }

  // One page of a pass (the kind's own step, a transform, a drain, a derive): the next cursor, null when it is done.
  async function passStep(ctx: Ctx, job: Job, pass: Pass) {
    const own = kinds[job.kind].steps?.[pass.step];
    if (own) return own(ctx, job, pass);
    if (pass.step === 'transform') return transform(ctx, job, pass);
    if (pass.step === 'drain') return (await drain(ctx, job, JOB_CHUNK, true)) ? 'more' : null;
    return derive(ctx, job, pass);
  }

  // A page of Draft rows copied into G through the kind's `copy`; values it cannot take are listed (the kind refuses them
  // after its last transform pass), values it erases and its counts go to the kind.
  async function transform(ctx: Ctx, job: Job, pass: Pass) {
    const kind = kinds[job.kind];
    const r = await copyPage(ctx.q, job, pass.tbl, kind.copy?.(job, pass.tbl));
    list(
      job,
      r.bad.map((id: string) => ({ table: pass.name, id })),
    );
    kind.lost?.(job, pass.tbl, pass.name, r.lost);
    kind.counted?.(job, r.counts);
    job.scanned += r.n;
    return r.n ? r.last : null;
  }

  // Rows a user wrote meanwhile are left to their replay: at D they may still be in the old shape.
  async function derive(ctx: Ctx, job: Job, pass: Pass) {
    const kind = kinds[job.kind];
    const rows = await derivePage(ctx.q, job, pass.tbl, kind.match?.(job), !!kind.only);
    if (rows.length) await apply(ctx, job, pass.name, rows, !!kind.every, !!pass.staged);
    job.scanned += rows.length;
    return rows.length ? rows.at(-1)!.id : null;
  }

  // Rows that refuse the job (a preview lists them all, up to CAP).
  function list(job: Job, rows: Select[]) {
    job.plan.failing = [
      ...new Map(
        [...(job.plan.failing ?? []), ...rows].map((r) => [JSON.stringify([r.table, r.id, r.path]), r]),
      ).values(),
    ].slice(0, CAP);
  }

  // Rows of table `name` at G through the kind's change and the write pipeline (features/rows/write.ts replace): written when they differ
  // from what is stored, and passed to the hooks then (every row when `all`); removals staged, then verified (`staged`: by a
  // later pass of the kind).
  async function apply(ctx: Ctx, job: Job, name: string, rows: Row[], all: boolean, staged = false) {
    const kind = kinds[job.kind];
    const out = rows.map((r) => (r.hit && kind.change ? kind.change(job, r) : r));
    const kept = out.filter((r): r is Row => !!r);
    const bad: Select[] = [];
    job.applied += await path.replace(ctx, [{ name, was: rows, out }], {
      all,
      staged,
      bad: job.dry ? bad : undefined,
      event: kept.length ? await kind.event?.(ctx, job, kept) : undefined,
    });
    list(job, bad);
  }

  // Replays recorded rows (up to `limit`) per table. A group that refuses goes back to the queue (its rows may wait for
  // others), except in the switch's `final` drain, where it fails the job; a preview lists its rows.
  async function drain(ctx: Ctx, job: Job, limit: number, final: boolean): Promise<number> {
    const rows = await takeDirty(ctx.q, job.id, limit);
    const own = new Set<string>(rows.filter((r) => r.own).map((r) => r.uid));
    const uids = [...new Set<string>(rows.map((r) => r.uid))];
    const draft = await rowsAt(ctx.q, { branch: job.branch, rev: job.base }, [...own]);
    const now = await rowsAt(ctx.q, ctx.p, uids);
    const groups = new Map<string, string[]>();
    const tblOf = (u: string) => (draft.get(u) ?? now.get(u))!.tbl;
    for (const u of uids) groups.set(tblOf(u), [...(groups.get(tblOf(u)) ?? []), u]);
    for (const [tbl, group] of groups) {
      const mark = await savepoint(ctx.q);
      try {
        await replay(ctx, job, tbl, group, own, draft);
        await releaseSavepoint(ctx.q);
      } catch (e) {
        const failsJob = !(e instanceof EngineError) || (final && !job.dry);
        if (failsJob) throw e;
        await rollbackToSavepoint(ctx.q, mark);
        if (job.dry) list(job, e.subjects);
        else await requeueDirty(ctx.q, job.id, group, [...own]);
      }
    }
    return rows.length;
  }

  // Rows a user removed at D are removed at G; the others they wrote are copied into G (in the new shape) and go through
  // the whole pipeline; recorded dependants are recomputed (written when they change).
  async function replay(
    ctx: Ctx,
    job: Job,
    tbl: string,
    uids: string[],
    own: Set<string>,
    draft: Map<string, { id: string | null }>,
  ) {
    const kind = kinds[job.kind];
    const isGone = (u: string) => own.has(u) && draft.get(u)?.id === null;
    const kept = uids.filter((u) => own.has(u) && !isGone(u));
    const name = tbl === CATALOG ? undefined : (await ctx.tables()).find((t) => t.uid === tbl)?.name;
    if (tbl !== CATALOG && !name) throw new EngineError('not_found', `table ${tbl} is not in the job's Draft yet`);
    const atG = async (us: string[]) =>
      (await generationOf(ctx.q, job, kind.match?.(job), us)).filter((r) => r.id !== null);
    // Each removed and verified alone, by uid: another row may show the same id at G (a user removed this one and created
    // that one at D).
    if (name) for (const r of await atG(uids.filter(isGone))) await path.write(ctx, [{ name, gone: [r] }]);
    // Ids are freed first: users may have swapped them at D (a row renamed, another one created with its old id).
    await freeIds(ctx.q, job, kept);
    if (kept.length) {
      const copied = await copyRows(ctx.q, job, tbl, kept, kind.copy?.(job, tbl));
      if (copied.bad.length)
        throw castFailed(copied.bad.slice(0, FIRST_N).map((id: string) => ({ table: name ?? tbl, id })));
      kind.lost?.(job, tbl, name ?? tbl, copied.lost); // written meanwhile: pending
    }
    if (!name) return;
    const rows = await atG(uids.filter((u) => !isGone(u)));
    await apply(
      ctx,
      job,
      name,
      rows.filter((r) => own.has(r.uid)),
      true,
    );
    await apply(
      ctx,
      job,
      name,
      rows.filter((r) => !own.has(r.uid)).map((r) => ({ ...r, hit: false })),
      false,
    ); // dependants: recomputed, never changed again
  }

  // Under the fence: the last rows replayed, then the Draft is G, or (a small job in a larger Draft) G's rows fold down into
  // D at once. A preview stops here and cleans up.
  async function cutover(ctx: Ctx, job: Job) {
    await fence(ctx.q, job.branch, converging(job) ? SHORT : LONG);
    while (await drain(ctx, job, JOB_CHUNK, true));
    if (job.dry || job.args.dry) return void (job.state = 'clean'); // args.dry: a strict dry run (its refusals as a real one's)
    await kinds[job.kind].switched?.(ctx.q, job); // before a down-fold: it finds its rows at G
    for (const s of storages) await s.switched?.(ctx.q, job);
    job.plan.folded = await foldDown(ctx.q, job);
    if (!job.plan.folded) await switchDraft(ctx.q, job.branch, job.base, job.seq!);
    noted('job', () => ({ job: job.id, branch: job.branch, jobKind: job.kind, phase: 'visible' }));
    job.state = 'sweep';
  }

  // Folds the rows left at D into G (none after a down-fold): one that has a version at G goes, the others are renumbered. Then DDL, done.
  async function sweep(c: pg.PoolClient, job: Job) {
    await fence(c, job.branch, SHORT);
    const folded = job.plan.folded ? 0 : await fold(c, job, SWEEP);
    job.scanned += folded;
    if (!folded)
      return async () => {
        await kinds[job.kind].declare?.(db, job);
        await sweptDone(db, job.id);
      };
    await saveJob(c, job);
  }

  // Deletes the job's rows, seq in (base, seq], a page per step (its group kept in the plan; a revert job has none); once
  // both passes are walked, the job ends. A revert's tables created in its Draft (`orphans`) lose their indexes first:
  // after the commit of the last page (a concurrent drop), the job ends in the step after it.
  async function clean(c: pg.PoolClient, job: Job) {
    job.plan ??= { passes: [] };
    job.plan.clean ??= { lo: job.base, hi: job.seq!, pass: 0, cursor: null };
    const rows: Group = job.plan.clean;
    if (rows.walked) return cleaned(c, job);
    const page = await drop(c, job.branch, rows);
    job.scanned += page.n;
    const orphans: string[] = job.args.orphans ?? [];
    const lastPage = !nextPage(rows, page.cursor);
    if (lastPage && !orphans.length) return cleaned(c, job);
    if (lastPage) rows.walked = true;
    await saveJob(c, job);
    if (lastPage) return () => dropOrphanIndexes(db, orphans);
  }
  async function cleaned(c: pg.PoolClient, job: Job) {
    await forgetDirty(c, job.id);
    const end = terminal(job);
    Object.assign(job, { state: end, seq: null });
    if (end !== 'done') noted('job', () => ({ job: job.id, branch: job.branch, jobKind: job.kind, phase: end }));
    if (job.state === 'failed') await kinds[job.kind]?.failed?.(c, job);
    await kinds[job.kind]?.cleaned?.(c, job);
    for (const s of storages) await s.cleaned?.(c, job);
    await saveJob(c, job);
  }

  return { new: start, run: advance, sweep, clean };
}
