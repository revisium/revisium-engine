// A branch's Draft as a whole: a fork, a commit (whole or a selection: partial.ts), a revert, the Draft's version; change
// sets (changesets.ts), written under the exclusive branch lock (one row, one set) and published or dropped as a part.
import type pg from 'pg';
import {
  EngineError,
  type At,
  type BranchInfo,
  type CommitOptions,
  type Operation,
  type Revision,
  type Select,
  type Wait,
} from '../../contract/types.ts';
import { changeSets } from '../../changesets.ts';
import { admit, admitted, type InDraft, type Guarded } from '../../guards.ts';
import type { Work } from '../../jobs/control.ts';
import { partial, type Item } from '../../partial.ts';
import type { CtxOf, Plugin } from '../../contract/plugin.ts';
import type { Point, Q, Scope } from '../../contract/store.ts';
import { branchList, commitDraft, insertFork, listed } from '../../store/branches.ts';
import { draftTables, dropOrphans } from '../../store/indexes.ts';
import { lockProject } from '../../store/locks.ts';
import { alive } from '../../store/retention.ts';
import { drafted, draftVersion, noted } from '../../store/requests.ts';
import { revisions } from '../../store/history.ts';
import { snapshot, transaction } from '../../store/tx.ts';
import { hasChanges, lockDraft, point } from '../../store/versions.ts';
import type { Schemas } from '../schema/catalog.ts';
import type { Edges } from '../refs/edges.ts';
import type { WritePath } from '../rows/write.ts';
import { revert as revertAll } from './revert.ts';

type Uses = {
  db: pg.Pool;
  plugins: Plugin[];
  hooks: Plugin[];
  schemas: Schemas;
  edges: Edges;
  path: WritePath;
  ctxOf: CtxOf;
  inDraft: InDraft;
  work: Work;
};

// The branches of a live project (deleted: not_found).
export const branches = (q: Q, s: Scope, deleted = false): Promise<BranchInfo[]> =>
  alive(q, s.project).then(async () => (await branchList(q, s.project, deleted)).rows.map(listed));
export const branchInfo = async (q: Q, s: Scope, name: string) => (await branches(q, s)).find((b) => b.name === name)!;

// A new branch sees its parent's lineage cut at the fork revision, plus itself. Under the project lock: the revision is
// a fork point before a squash decides, or not found (retention.ts). Returns it as `branches` lists it.
export async function fork(db: pg.Pool, s: Scope, name: string, from: At) {
  const fromDraft = !('rev' in from) && from.at === 'draft';
  if (fromDraft) throw new EngineError('unsupported', 'fork from a Draft');
  return transaction(db, async (c) => {
    await lockProject(c, s.project);
    await insertFork(c, s.project, await point(c, s, from), name);
    return branchInfo(c, s, name);
  });
}

// Partial commit or revert of the Draft `p` the caller locked and admitted for `op` (a commit never holds part of a job,
// a revert waits out a sweep); then change sets keep only their live changes, `ended` (a published or dropped set) leaves.
// A commit's revision keeps `message`.
async function part(
  engine: Uses,
  q: pg.PoolClient,
  s: Scope,
  branch: string,
  p: Point,
  select: Select[] | Item[],
  op: Guarded,
  { ended, message }: { ended?: string; message?: string } = {},
) {
  const isCommit = op === 'commit' || op === 'publishChangeSet';
  const along = await partial(engine, q, p.branch, select, isCommit, message);
  const after = await point(q, s, { branch, at: 'draft' }); // read again after the publish
  await (await changeSets(q, after)).prune(ended);
  if (!isCommit) return drafted(q, after);
  return { ...(await newest(q, s, branch)), ...(along.length ? { along } : {}) };
}
// The revision a commit made, as `revisions` lists it.
const newest = async (q: Q, s: Scope, branch: string) => (await revisions(q, s, branch, 1))[0];

// The Draft becomes a revision by getting a rev row, with the message if any; the branch gets a fresh Draft number. A
// Draft equal to Head (net) is refused, no_changes; a message above 2,048 bytes, invalid_data (store/tx.ts). With a
// selection: only the selected part (partial.ts). Returns the new revision (dry: the one it would make, nothing kept).
export const commit = (engine: Uses, s: Scope, branch: string, o: CommitOptions = {}): Promise<Revision> =>
  transaction(
    engine.db,
    (q) => (o.select ? commitPart(engine, q, s, branch, o) : commitAll(engine, q, s, branch, o)),
    '',
    o.dry,
  );
const commitPart = async (engine: Uses, q: pg.PoolClient, s: Scope, branch: string, o: CommitOptions) =>
  part(engine, q, s, branch, await admitted(q, s, branch, 'commit', true), o.select!, 'commit', o) as Promise<Revision>;
async function commitAll(engine: Uses, q: pg.PoolClient, s: Scope, branch: string, o: CommitOptions) {
  const p = await admitted(q, s, branch, 'commit', true);
  const head = await point(q, s, { branch, at: 'head' });
  if (!(await hasChanges(q, head, p))) throw new EngineError('no_changes', `the Draft of ${branch} equals its Head`);
  for (const pl of engine.plugins) await pl.beforeCommit?.(engine.ctxOf(q, p));
  await commitDraft(q, p, o.message);
  noted('commit', () => ({ branch: p.branch, rev: p.rev, parent: head.rev }));
  return newest(q, s, branch);
}

// A partial revert in its own transaction (`run` returns the tables written in the Draft before it, and its result); then
// the indexes of those it removed (created in the Draft) are dropped.
async function revertPart<T>(engine: Uses, run: (q: pg.PoolClient) => Promise<[string[], T]>) {
  const [written, out] = await transaction(engine.db, run);
  await dropOrphans(engine.db, written);
  return out;
}

// Detaches the Draft's versions (rows, schemas, migration, unfinished jobs) at once; a job deletes them, waited for
// (features/draft/revert.ts). A partial revert finishes in the call: no job.
export async function revert(
  engine: Uses,
  s: Scope,
  branch: string,
  select?: Select[],
  o: Wait = {},
): Promise<Operation> {
  if (!select) return engine.work.operation(s, await revertAll(engine.db, s, branch), o);
  await revertPart(engine, async (q) => {
    const p = await admitted(q, s, branch, 'revert(select)', true);
    const written = await draftTables(q, p);
    await part(engine, q, s, branch, p, select, 'revert(select)');
    return [written, null];
  });
  return { done: true };
}

// The Draft's version (for `expectDraft`) and whether it differs from Head, in one snapshot.
export const draft = (db: pg.Pool, s: Scope, branch: string) =>
  snapshot(db, s, { branch, at: 'draft' }, async (q, p) => ({
    version: await draftVersion(q, p),
    changes: await hasChanges(q, await point(q, s, { branch, at: 'head' }), p),
  }));

// A change of the change sets, under the exclusive branch lock; returns the Draft's version after it.
const setsWrite = (
  engine: Uses,
  s: Scope,
  branch: string,
  op: Guarded,
  edit: (sets: Awaited<ReturnType<typeof changeSets>>) => Promise<unknown>,
) =>
  engine.inDraft(
    s,
    branch,
    op,
    async (ctx) => {
      await edit(await changeSets(ctx.q, ctx.p));
      return drafted(ctx.q, ctx.p);
    },
    true,
  );
export const createChangeSet = (engine: Uses, s: Scope, branch: string, name: string) =>
  setsWrite(engine, s, branch, 'createChangeSet', (sets) => sets.create(name));
export const addToChangeSet = (engine: Uses, s: Scope, branch: string, name: string, select: Select[]) =>
  setsWrite(engine, s, branch, 'addToChangeSet', (sets) => sets.add(name, select));
export const removeFromChangeSet = (engine: Uses, s: Scope, branch: string, name: string, select: Select[]) =>
  setsWrite(engine, s, branch, 'removeFromChangeSet', (sets) => sets.remove(name, select));
export const changeSetsOf = (db: pg.Pool, s: Scope, branch: string) =>
  snapshot(db, s, { branch, at: 'draft' }, async (q, p) => (await changeSets(q, p)).list());
export const publishChangeSet = (engine: Uses, s: Scope, branch: string, name: string, message?: string) =>
  transaction(engine.db, async (q) => {
    const p = await admitted(q, s, branch, 'publishChangeSet', true);
    const items = (await changeSets(q, p)).items(name);
    if (!items.length) throw new EngineError('no_changes', `change set ${name} has no changes`);
    return part(engine, q, s, branch, p, items, 'publishChangeSet', { ended: name, message }) as Promise<Revision>;
  });
export const dropChangeSet = (engine: Uses, s: Scope, branch: string, name: string, withRevert = false) =>
  revertPart(engine, async (q) => {
    const p = await lockDraft(q, s, branch, true);
    const items = (await changeSets(q, p)).items(name);
    const reverting = withRevert && items.length > 0;
    if (!reverting) {
      await (await changeSets(q, p)).prune(name);
      return [[], await drafted(q, p)];
    }
    await admit(q, p.branch, 'dropChangeSet');
    const written = await draftTables(q, p);
    return [written, await part(engine, q, s, branch, p, items, 'dropChangeSet', { ended: name })];
  });
