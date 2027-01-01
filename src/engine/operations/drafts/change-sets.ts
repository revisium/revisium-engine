// Change sets (partial change-sets.ts): written under the exclusive branch lock (one row, one set), published or dropped
// as a part of the Draft.
import { EngineError, type Revision, type Select } from '../../foundation/types/index.ts';
import { snapshot } from '../../foundation/db/index.ts';
import { admit, admittedExclusively, type Guarded } from '../../runtime/draft-states/index.ts';
import { drafted, writeTransaction } from '../../versioning/call-context/index.ts';
import { lockDraft } from '../../versioning/branches/index.ts';
import { tablesWrittenInDraft } from '../../data/indexes/index.ts';
import { changeSets } from '../partial/index.ts';
import { part, revertPart, type PartRequest } from './commit-or-revert-part.ts';
import type { Handle } from './types.ts';

type Sets = Awaited<ReturnType<typeof changeSets>>;

// Under the exclusive branch lock; returns the Draft's version after it.
const setsWrite = ({ engine, s }: Handle, branch: string, op: Guarded, edit: (sets: Sets) => Promise<unknown>) =>
  engine.inDraftExclusively(s, branch, op, async (ctx) => {
    await edit(await changeSets(ctx.q, ctx.p));
    return drafted(ctx.q, ctx.p);
  });

export const createChangeSet = (h: Handle, branch: string, name: string) =>
  setsWrite(h, branch, 'createChangeSet', (sets) => sets.create(name));

export const addToChangeSet = (h: Handle, branch: string, name: string, select: Select[]) =>
  setsWrite(h, branch, 'addToChangeSet', (sets) => sets.add(name, select));

export const removeFromChangeSet = (h: Handle, branch: string, name: string, select: Select[]) =>
  setsWrite(h, branch, 'removeFromChangeSet', (sets) => sets.remove(name, select));

export const changeSetsOf = ({ engine, s }: Handle, branch: string) =>
  snapshot(engine.db, s, { branch, at: 'draft' }, async (q, p) => (await changeSets(q, p)).list());

export const publishChangeSet = (
  { engine, s }: Handle,
  branch: string,
  name: string,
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
  { engine, s }: Handle,
  branch: string,
  name: string,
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
