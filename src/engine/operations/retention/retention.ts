// Retention: soft delete, restore and purge of branches and projects; pins; squash by a policy (after commits) or on
// demand; forgetting stored requests. Nothing is removed unless a host call or a configured policy asks. SQL:
// store/retention.ts.
import {
  EngineError,
  type Operation,
  type Retained,
  type Retention,
  type SquashOptions,
  type SquashResult,
  type Wait,
} from '../../foundation/types/types.ts';
import type pg from 'pg';
import { admit } from '../../runtime/draft-guard/guards.ts';
import { enqueue, type Work as Control } from '../../runtime/jobs/control.ts';
import type { Job, Kind } from '../../runtime/jobs/jobs.ts';
import { dropJob } from '../../runtime/jobs/store/jobs.ts';
import { branchInfo } from '../../versioning/branches/store/branches.ts';
import { dropIndex, orphanIndex } from '../../data/indexes/index.ts';
import {
  admitPurge,
  alive,
  branchPolicy,
  deletedAncestors,
  dropVersions,
  family,
  forget,
  inForce,
  keep,
  lockedProject,
  markDeleted,
  markRestored,
  pinRev,
  projectBranches,
  projectPolicy,
  purged,
  purgedBranches,
  sealChunk,
  sealedUpTo,
  softDeleteProject,
  softRestoreProject,
  sweep,
  unpinRev,
  unsealed,
} from './store/retention.ts';
import { forgetRequests } from '../../versioning/calls/store/requests.ts';
import { lockProject } from '../../foundation/db/store/locks.ts';
import { point, SNAPSHOT, transaction } from '../../foundation/db/store/tx.ts';
import type { Q, Scope } from '../../foundation/db/store.ts';
import { advance, type Group } from '../../runtime/generations/store/chunks.ts';
import { fence } from '../../versioning/versions/store/versions.ts';
import type { Storage } from '../../runtime/plugin-host/storage.ts';

type Work = Pick<Control, 'operation' | 'gone'>;
type Cascade = { cascade?: boolean };
const COUNTS = ['keepLast', 'keepFirst', 'keepHourly', 'keepDaily', 'keepWeekly', 'keepMonthly', 'keepYearly'];
const CHUNK = 1000;
const STEP_MS = 200; // a seal or sweep step runs chunks for about this long: one commit for many cheap chunks, a short turn

// A policy keeps something by its own rules: counts are positive integers, keepWithin is '<n>h' or '<n>d'.
function valid(p: Retention): Retention {
  const ok = (k: string, v: unknown) => {
    if (k === 'keepWithin') return /^[1-9]\d*[hd]$/.test(String(v));
    return COUNTS.includes(k) && Number.isInteger(v) && (v as number) > 0;
  };
  const isPolicy =
    p && typeof p === 'object' && Object.keys(p).length > 0 && Object.entries(p).every(([k, v]) => ok(k, v));
  if (!isPolicy) throw new EngineError('unsupported', `not a retention policy: ${JSON.stringify(p)}`);
  return p;
}
const names = (bs: { name: string }[]) => bs.map((b) => b.name).join(', ');
// Branches `below` descend from `branch`: refused, with what to do instead.
const descendants = (branch: string, below: { name: string }[], remedy: string) =>
  new EngineError(
    'in_use',
    `branches descend from ${branch}: ${names(below)}; ${remedy}`,
    below.map((b) => ({ table: '#branches', id: b.name })),
  );
// A purge as an operation: its job removes its own row at the end, so it is waited for by id alone.
async function purging(work: Work, id: string, o: Wait): Promise<Operation> {
  if (o.wait === false) return { job: id, done: false };
  await work.gone(id);
  return { job: id, done: true };
}

// A dry squash: every revision of the squashed branch with the reasons it stays (none: it would go).
const retained = async (q: Q, x: { branch: number; policy: Retention; before: string | null }): Promise<Retained[]> =>
  (await keep(q, x.branch, x.policy, x.before)).map(({ at, ...r }) => ({ ...r, committedAt: at.toISOString() }));

// The methods of a project handle. `locked`: under the project lock, in a live project (deleted: not_found), so the
// calls that name no branch are refused there too.
export function retention(db: pg.Pool, work: Work, s: Scope) {
  const locked = <T>(fn: (q: Q) => Promise<T>) =>
    transaction(db, async (c) => {
      await lockProject(c, s.project);
      await alive(c, s.project);
      return fn(c);
    });
  const read = <T>(fn: (q: Q) => Promise<T>) => transaction(db, fn, SNAPSHOT); // a read snapshot
  const branchId = async (q: Q, branch: string) => (await point(q, s, { branch, at: 'head' })).branch;
  // A squash's branch, policy (one-off, else the one in force unless only a floor is given) and floor (a revision number).
  async function squashing(q: Q, branch: string, o: SquashOptions) {
    const b = await point(q, s, { branch, at: 'head' });
    const before = o.before === undefined ? null : await point(q, s, { rev: o.before });
    const onAnotherBranch = before && before.branch !== b.branch;
    if (onAnotherBranch) throw new EngineError('not_found', `no revision ${o.before} on ${branch}`);
    const policy = o.policy ? valid(o.policy) : before ? {} : (await inForce(q, b.branch))?.policy;
    if (!policy) throw new EngineError('invalid_state', `${branch}: no retention policy in force and none given`);
    return { branch: b.branch, policy, before: before?.rev ?? null };
  }

  return {
    // Hidden from every read and write by name or revision id; nothing else changes. Refused while a live branch descends
    // from it, unless `cascade` deletes them too (one time for all).
    async deleteBranch(branch: string, o: Cascade = {}) {
      await locked(async (q) => {
        const live = (await family(q, s.project, branch)).filter((b) => !b.deleted);
        const named = live.find((b) => b.root);
        const below = live.filter((b) => !b.root);
        if (!named) throw new EngineError('not_found', `no such branch: ${branch}`);
        if (named.first) throw new EngineError('invalid_state', `${branch} is the first branch: delete the project`);
        if (below.length && !o.cascade) throw descendants(branch, below, 'delete them first or pass cascade');
        for (const b of live) await admit(q, b.id, 'deleteBranch');
        await markDeleted(
          q,
          live.map((b) => b.id),
        );
      });
    },
    // Back as it was; `cascade`: with the branches deleted in the same act. Refused under a deleted ancestor or a purge.
    restoreBranch: (branch: string, o: Cascade = {}) =>
      locked(async (q) => {
        const all = await family(q, s.project, branch);
        const root = all.find((b) => b.root && b.deleted);
        if (!root) throw new EngineError('not_found', `no deleted branch: ${branch}`);
        const { rows: up } = await deletedAncestors(q, root.id);
        if (up.length)
          throw new EngineError('invalid_state', `${branch} descends from deleted ${names(up)}: restore that first`);
        const deletedTogether = (b: { deleted: unknown }) => o.cascade && b.deleted === root.deleted;
        const back = all.filter((b) => b.root || deletedTogether(b));
        for (const b of back) await admit(q, b.id, 'restoreBranch');
        await markRestored(
          q,
          back.map((b) => b.id),
        );
        return branchInfo(q, s, branch);
      }),
    // Final: a deleted branch (`cascade`: with every branch below it) and all it wrote, as a job of it that ends by removing
    // itself; waited for by its id.
    async purgeBranch(branch: string, o: Cascade & Wait = {}) {
      const id = await locked(async (q) => {
        const all = await family(q, s.project, branch);
        const root = all.find((b) => b.root);
        const ids = all.map((b) => b.id);
        if (!root) throw new EngineError('not_found', `no such branch: ${branch}`);
        if (!root.deleted) throw new EngineError('invalid_state', `${branch} is not deleted: delete it first`);
        const below = all.filter((b) => !b.root);
        if (all.length > 1 && !o.cascade) throw descendants(branch, below, 'pass cascade');
        return admitPurge(q, s.project, ids, root.id, { branches: ids });
      });
      return purging(work, id, o);
    },

    // A pinned revision is never squashed (a label replaces the one before).
    pin: (rev: string, label: string) =>
      locked(async (q) => {
        await pinRev(q, (await point(q, s, { rev })).rev, label);
      }),
    unpin: (rev: string) =>
      locked(async (q) => {
        await unpinRev(q, (await point(q, s, { rev })).rev);
      }),

    // The policy of the project, or of one branch (replacing the project's there; 'off': never automatically; null: the project's).
    async setRetention(policy: Retention | 'off' | null, { branch }: { branch?: string } = {}) {
      const v = policy === null ? null : JSON.stringify(policy === 'off' ? policy : valid(policy));
      await locked(async (q) => {
        if (branch) await branchPolicy(q, await branchId(q, branch), v);
        else await projectPolicy(q, s.project, v);
      });
    },
    retention: (branch: string) => read(async (q) => (await inForce(q, await branchId(q, branch)))!.policy),
    // A run now, as a job: the policy in force, a one-off one, or (`before` alone) everything older than `before` not
    // protected. Dry: every revision with the reasons it stays (none: a squash with these arguments removes it).
    async squash(branch: string, o: SquashOptions = {}): Promise<Operation<Retained[] | SquashResult>> {
      if (o.dry) return { done: true, result: await read(async (q) => retained(q, await squashing(q, branch, o))) };
      const id = await transaction(db, async (q) => {
        const x = await squashing(q, branch, o);
        const asked = o.policy || x.before; // a run not by the policy in force: it carries its own
        return enqueue(q, x.branch, {
          kind: 'squash',
          args: { ...(asked ? { policy: x.policy } : {}), before: x.before },
        });
      });
      return work.operation(s, id, o);
    },
    // Stored request ids older than `before` (ISO time): a retry with one is a new call.
    forgetRequests: (before: string) =>
      locked(async (q) => ({ forgotten: (await forgetRequests(q, s.project, before)).rowCount ?? 0 })),
  };
}

// The root's methods on projects.
export function projectRetention(db: pg.Pool, work: Work) {
  // A project by name, its row locked and the project lock taken; `deleted`: the state it must be in.
  async function project(q: Q, name: string, deleted: boolean) {
    const {
      rows: [p],
    } = await lockedProject(q, name);
    const missing = !p || (!deleted && p.deleted);
    if (missing) throw new EngineError('not_found', `no such project: ${name}`);
    if (deleted && !p.deleted) throw new EngineError('invalid_state', `project ${name} is not deleted`);
    await lockProject(q, p.id);
    return p as { id: number; deleted: string };
  }
  // Its branches (live, or deleted with it), rows locked, each passing the guard of `op`.
  const branches = async (q: Q, p: { id: number; deleted: string | null }, op: 'deleteBranch' | 'restoreBranch') => {
    const { rows } = await projectBranches(q, p.id, p.deleted);
    for (const b of rows) await admit(q, b.id, op);
  };
  return {
    // Its handles and every name in it answer not_found; restore brings back the branches that were live then.
    deleteProject: (name: string) =>
      transaction(db, async (q) => {
        if (name === 'default') throw new EngineError('invalid_state', 'project default cannot be deleted');
        const p = await project(q, name, false);
        await branches(q, p, 'deleteBranch');
        await softDeleteProject(q, p.id);
      }),
    restoreProject: (name: string) =>
      transaction(db, async (q) => {
        const p = await project(q, name, true);
        await branches(q, p, 'restoreBranch');
        await softRestoreProject(q, p.id, p.deleted);
        return { name };
      }),
    // Final, as a job of its first branch: every branch, then its owners' records (contract/storage.ts), requests, itself.
    async purgeProject(name: string, o: Wait = {}) {
      const id = await transaction(db, async (q) => {
        const p = await project(q, name, true);
        const { rows } = await purgedBranches(q, p.id);
        return admitPurge(
          q,
          p.id,
          rows.map((b) => b.id),
          rows.find((b) => b.first).id,
          { branches: rows.map((b) => b.id), project: p.id },
        );
      });
      return purging(work, id, o);
    },
  };
}

// The purge kind: the versions of its branches in chunks, collecting the tables whose catalog
// rows go; then each physical index of a table no catalog version is left of, dropped after the step's commit; then the
// owners' (contract/storage.ts) and the rest, in one transaction.
export const purge = (storages: Storage[]): Kind => ({
  async step(q, job) {
    job.plan ??= { passes: [], tables: [] };
    const p = job.plan;
    const args = job.args as { branches: number[]; project?: number };
    if (!p.indexes) {
      const r = await dropVersions(q, args.branches);
      Object.assign(p, { tables: [...new Set([...p.tables, ...r.tables])], indexes: r.n === 0 });
      job.applied += r.n;
      return false;
    }
    const ix = await orphanIndex(q, p.tables);
    if (ix) return () => dropIndex(q, ix);
    for (const s of storages) await s.purged?.(q, { project: args.project, branches: args.branches });
    await purged(q, args.branches, args.project);
    return true;
  },
});

// A squash run: the keep rule evaluated outside any lock; under the project lock and the
// branch row, up to CHUNK unkept revisions rechecked and removed; then the sweep, group by group, two passes each; a
// backlog takes more rounds. A changed policy or a deleted branch ends it. An automatic run removes its own job row.
export const squash: Kind = {
  async step(q, job) {
    job.plan ??= { passes: [] };
    const p = job.plan;
    const g: Group | undefined = p.groups?.[0];
    const b = await liveBranch(q, job.branch);
    const branchGone = !b;
    if (branchGone) return ended(q, job); // its purge may be running
    if (g) {
      const walked = await timeBoxed(async () => {
        const r = await sweep(q, job.branch, g);
        Object.assign(job, { scanned: job.scanned + r.n, applied: job.applied + r.deleted });
        return !advance(g, r.cursor);
      });
      if (walked) p.groups.shift();
      return false;
    }
    const policy = async () => job.args.policy ?? (await inForce(q, job.branch))?.policy;
    const was = await policy();
    const finished = (p.groups && !p.more) || !was; // the last batch swept, or no policy any more
    if (finished) return ended(q, job);
    const unkept = (await keep(q, job.branch, was, job.args.before)).filter((r) => !r.keep.length).map((r) => r.rev);
    if (!unkept.length) return ended(q, job);
    await lockProject(q, b.project);
    await fence(q, job.branch, '1s');
    const changedMeanwhile =
      JSON.stringify(await policy()) !== JSON.stringify(was) || (await inForce(q, job.branch))!.deleted;
    if (changedMeanwhile) return ended(q, job);
    const { removed, groups } = await forget(q, job.branch, unkept.slice(0, CHUNK), job.args.before);
    Object.assign(p, { groups, removed: [...(p.removed ?? []), ...removed], more: unkept.length > CHUNK });
    return false;
  },
  result: (job) => ({ removed: job.plan?.removed ?? [] }), // the revisions it removed, oldest first (SquashResult)
};

// The seal, queued by every commit: each version the branch wrote since the last seal, up to Head as the
// run first reads it, ends the version before it (`ended`, the readers' hint; no Draft path writes it); then the mark
// moves to that Head. Chunks for STEP_MS a step (a small commit: one step, both passes). A deleted branch ends it (a
// later commit's seal covers the rest).
export const seal: Kind = {
  async step(q, job) {
    const branchGone = !(await liveBranch(q, job.branch));
    if (branchGone) return ended(q, job);
    job.plan ??= { passes: [], group: await unsealed(q, job.branch) };
    const g: Group = job.plan.group;
    const walked = await timeBoxed(async () => {
      const r = await sealChunk(q, job.branch, g);
      job.scanned += r.n;
      return !advance(g, r.cursor);
    });
    if (!walked) return false;
    await sealedUpTo(q, job.branch, g.hi);
    return ended(q, job);
  },
};

// The policy row of a run's branch while the branch is live (none: deleted, or purged).
async function liveBranch(q: Q, branch: number) {
  const b = await inForce(q, branch);
  const live = b && !b.deleted;
  return live ? b : undefined;
}

// Chunks of one step, each returning whether the group is walked, until it is (true) or STEP_MS has passed (false).
async function timeBoxed(chunk: () => Promise<boolean>): Promise<boolean> {
  const began = Date.now();
  const inTime = () => Date.now() - began < STEP_MS;
  while (inTime()) if (await chunk()) return true;
  return false;
}

// The run is over: an automatic one (a keyed job) removes its own job row.
async function ended(q: Q, job: Job) {
  if (job.key) await dropJob(q, job.id);
  return true;
}
