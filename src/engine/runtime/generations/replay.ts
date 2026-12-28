import { EngineError, FIRST_N } from '../../foundation/types/index.ts';
import { releaseSavepoint } from '../../foundation/db/index.ts';
import { rollbackToSavepoint, savepoint } from '../../versioning/calls/index.ts';
import { CATALOG, rowsAt } from '../../versioning/versions/index.ts';
import type { Removed, Row, Step } from './types.ts';
import { apply } from './passes.ts';
import { castFailed, listFailing } from './failing.ts';
import { copyRows } from './store/copy.ts';
import { requeueDirty, takeDirty } from './store/dirty.ts';
import { freeIds, generationOf } from './store/rows.ts';

// The recorded rows taken off the record: those a user wrote (`own`), as they are in the Draft, grouped by table.
type Taken = { own: Set<string>; draft: Map<string, { id: string | null }>; groups: Map<string, string[]> };

type Group = { tbl: string; uids: string[] };

// Replays recorded rows (up to `limit`) per table. A group that refuses goes back to the queue (its rows may wait for
// others), except in the switch's `final` drain, where it fails the job; a preview lists its rows. The kind gets the
// matching rows the replayed groups removed, when it stages them.
export async function drain(s: Step, limit: number, final: boolean): Promise<number> {
  const rows = await takeDirty(s.ctx.q, s.job.id, limit);
  const taken = await takenRows(s, rows);
  const removed: Removed[] = [];
  for (const [tbl, uids] of taken.groups) {
    removed.push(...(await replayGroup(s, { tbl, uids }, taken, final)));
  }
  if (removed.length) {
    await s.kind.drained?.(s.ctx, s.job, removed);
  }
  return rows.length;
}

async function takenRows({ ctx, job }: Step, rows: { uid: string; own: boolean }[]): Promise<Taken> {
  const own = new Set<string>(rows.filter((r) => r.own).map((r) => r.uid));
  const uids = [...new Set<string>(rows.map((r) => r.uid))];
  const draft = await rowsAt(ctx.q, { branch: job.branch, rev: job.base }, [...own]);
  const now = await rowsAt(ctx.q, ctx.p, uids);
  const groups = new Map<string, string[]>();
  const tblOf = (u: string) => (draft.get(u) ?? now.get(u))!.tbl;
  for (const u of uids) {
    groups.set(tblOf(u), [...(groups.get(tblOf(u)) ?? []), u]);
  }
  return { own, draft, groups };
}

async function replayGroup(s: Step, group: Group, taken: Taken, final: boolean): Promise<Removed[]> {
  const { ctx, job } = s;
  const mark = await savepoint(ctx.q);
  try {
    const removed = await replay(s, group, taken);
    await releaseSavepoint(ctx.q);
    return removed;
  } catch (e) {
    const failsJob = !(e instanceof EngineError) || (final && !job.dry);
    if (failsJob) {
      throw e;
    }
    await rollbackToSavepoint(ctx.q, mark);
    if (job.dry) {
      listFailing(job, e.subjects);
    } else {
      await requeueDirty(ctx.q, job.id, group.uids, [...taken.own]);
    }
    return [];
  }
}

// Rows a user removed at D are removed at G; the others they wrote are copied into G (in the new shape) and go through
// the whole pipeline; recorded dependants are recomputed, written when they change, never changed again. Returns the
// matching rows it removed, when the kind stages them.
async function replay(s: Step, { tbl, uids }: Group, { own, draft }: Taken): Promise<Removed[]> {
  const isGone = (u: string) => own.has(u) && draft.get(u)?.id === null;
  const name = await tableName(s, tbl);
  if (name) {
    await removeGone(s, name, uids.filter(isGone));
  }
  await copyWritten(s, { tbl, uids: uids.filter((u) => own.has(u) && !isGone(u)) }, name);
  if (!name) {
    return [];
  }
  const rows = await atG(
    s,
    uids.filter((u) => !isGone(u)),
  );
  const staged = !!s.kind.stagesReplayed?.(s.job);
  const removed = await apply(
    s,
    name,
    rows.filter((r) => own.has(r.uid)),
    { all: true, staged },
  );
  await apply(
    s,
    name,
    rows.filter((r) => !own.has(r.uid)).map((r) => ({ ...r, hit: false })),
    { all: false },
  );

  return stagedRemovals(name, staged ? removed : []);
}

const stagedRemovals = (name: string, rows: Row[]): Removed[] => (rows.length ? [{ name, rows }] : []);

// None for the catalog.
async function tableName(s: Step, tbl: string): Promise<string | undefined> {
  if (tbl === CATALOG) {
    return undefined;
  }
  const name = (await s.ctx.tables()).find((t) => t.uid === tbl)?.name;
  if (!name) {
    throw new EngineError('not_found', `table ${tbl} is not in the job's Draft yet`);
  }
  return name;
}

const atG = async (s: Step, uids: string[]) =>
  (await generationOf(s.ctx.q, s.job, s.kind.match?.(s.job), uids)).filter((r) => r.id !== null);

// Each removed and verified alone, by uid: another row may show the same id at G (a user removed this one and created
// that one at D).
async function removeGone(s: Step, name: string, gone: string[]) {
  for (const r of await atG(s, gone)) {
    await s.parts.path.write(s.ctx, [{ name, gone: [r] }]);
  }
}

// Ids are freed first: users may have swapped them at D (a row renamed, another one created with its old id). The
// erased values of a row written meanwhile are pending.
async function copyWritten(s: Step, group: Group, name: string | undefined) {
  const { ctx, job, kind } = s;
  await freeIds(ctx.q, job, group.uids);
  if (!group.uids.length) {
    return;
  }
  const copied = await copyRows(ctx.q, job, group, kind.copy?.(job, group.tbl));
  if (copied.bad.length) {
    throw castFailed(copied.bad.slice(0, FIRST_N).map((id: string) => ({ table: name ?? group.tbl, id })));
  }
  kind.lost?.(job, group.tbl, name ?? group.tbl, copied.lost);
}
