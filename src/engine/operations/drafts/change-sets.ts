// Change sets (partial changesets.ts): written under the exclusive branch lock (one row, one set), published or dropped
// as a part of the Draft.
import type pg from 'pg';
import { EngineError, type Revision, type Select } from '../../foundation/types/types.ts';
import { snapshot, type Scope } from '../../foundation/db/index.ts';
import { admit, admittedExclusively, type Guarded } from '../../runtime/draft-guard/index.ts';
import { drafted, writeTransaction } from '../../versioning/calls/index.ts';
import { lockDraft } from '../../versioning/branches/index.ts';
import { tablesWrittenInDraft } from '../../data/indexes/index.ts';
import { changeSets } from '../partial/index.ts';
import { part, revertPart, type PartRequest } from './part.ts';
import type { ChangeSet, Uses } from './types.ts';

type Sets = Awaited<ReturnType<typeof changeSets>>;

type SetsWrite = { branch: string; op: Guarded; edit: (sets: Sets) => Promise<unknown> };

// Under the exclusive branch lock; returns the Draft's version after it.
const setsWrite = (engine: Uses, s: Scope, { branch, op, edit }: SetsWrite) =>
  engine.inDraftExclusively(s, branch, op, async (ctx) => {
    await edit(await changeSets(ctx.q, ctx.p));
    return drafted(ctx.q, ctx.p);
  });

export const createChangeSet = (engine: Uses, s: Scope, { branch, name }: ChangeSet) =>
  setsWrite(engine, s, { branch, op: 'createChangeSet', edit: (sets) => sets.create(name) });

export const addToChangeSet = (engine: Uses, s: Scope, { branch, name }: ChangeSet, select: Select[]) =>
  setsWrite(engine, s, { branch, op: 'addToChangeSet', edit: (sets) => sets.add(name, select) });

export const removeFromChangeSet = (engine: Uses, s: Scope, { branch, name }: ChangeSet, select: Select[]) =>
  setsWrite(engine, s, { branch, op: 'removeFromChangeSet', edit: (sets) => sets.remove(name, select) });

export const changeSetsOf = (db: pg.Pool, s: Scope, branch: string) =>
  snapshot(db, s, { branch, at: 'draft' }, async (q, p) => (await changeSets(q, p)).list());

export const publishChangeSet = (
  engine: Uses,
  s: Scope,
  { branch, name }: ChangeSet,
  { message }: { message?: string } = {},
) =>
  writeTransaction(engine.db, async (q) => {
    const p = await admittedExclusively(q, s, branch, 'publishChangeSet');
    const items = (await changeSets(q, p)).items(name);
    if (!items.length) {
      throw new EngineError('no_changes', `change set ${name} has no changes`);
    }

    const publish: PartRequest = { select: items, op: 'publishChangeSet', ended: name, message };
    return part(engine, q, { s, branch, p }, publish) as Promise<Revision>;
  });

export const dropChangeSet = (
  engine: Uses,
  s: Scope,
  { branch, name }: ChangeSet,
  { revert = false }: { revert?: boolean } = {},
) =>
  revertPart(engine, async (q) => {
    const p = await lockDraft(q, s, branch, true);
    const items = (await changeSets(q, p)).items(name);
    const reverting = revert && items.length > 0;
    if (!reverting) {
      await (await changeSets(q, p)).prune(name);
      return [[], await drafted(q, p)];
    }

    await admit(q, p.branch, 'dropChangeSet');
    const written = await tablesWrittenInDraft(q, p);
    return [written, await part(engine, q, { s, branch, p }, { select: items, op: 'dropChangeSet', ended: name })];
  });
