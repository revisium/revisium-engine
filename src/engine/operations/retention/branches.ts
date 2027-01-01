import { EngineError, type Operation, type Wait } from '../../foundation/types/index.ts';
import { admit } from '../../runtime/draft-states/index.ts';
import { branchInfo, markDeleted, markRestored } from '../../versioning/branches/index.ts';
import { locked, type Handle } from './locking.ts';
import { admitPurge, purging } from './purge-request.ts';
import { deletedAncestors, family } from './store/family.ts';

export type Cascade = { cascade?: boolean };

const names = (bs: { name: string }[]) => bs.map((b) => b.name).join(', ');

// Branches `below` descend from `branch`: refused, with what to do instead.
const descendants = (branch: string, below: { name: string }[], remedy: string) =>
  new EngineError(
    'in_use',
    `branches descend from ${branch}: ${names(below)}; ${remedy}`,
    below.map((b) => ({ table: '#branches', id: b.name })),
  );

// Hidden from every read and write by name or revision id; nothing else changes. Refused while a live branch descends
// from it, unless `cascade` deletes them too (one time for all).
export async function deleteBranch(h: Handle, branch: string, o: Cascade): Promise<void> {
  await locked(h, async (q) => {
    const live = (await family(q, h.s.project, branch)).filter((b) => !b.deleted);
    const named = live.find((b) => b.root);
    const below = live.filter((b) => !b.root);
    if (!named) {
      throw new EngineError('not_found', `no such branch: ${branch}`);
    }

    if (named.first) {
      throw new EngineError('invalid_state', `${branch} is the first branch: delete the project`);
    }

    if (below.length && !o.cascade) {
      throw descendants(branch, below, 'delete them first or pass cascade');
    }

    for (const b of live) {
      await admit(q, b.id, 'deleteBranch');
    }

    await markDeleted(
      q,
      live.map((b) => b.id),
    );
  });
}

// Back as it was; `cascade`: with the branches deleted in the same act. Refused under a deleted ancestor or a purge.
export const restoreBranch = (h: Handle, branch: string, o: Cascade) =>
  locked(h, async (q) => {
    const all = await family(q, h.s.project, branch);
    const root = all.find((b) => b.root && b.deleted);
    if (!root) {
      throw new EngineError('not_found', `no deleted branch: ${branch}`);
    }

    const { rows: up } = await deletedAncestors(q, root.id);
    if (up.length) {
      throw new EngineError('invalid_state', `${branch} descends from deleted ${names(up)}: restore that first`);
    }

    const deletedTogether = (b: { deleted: unknown }) => o.cascade && b.deleted === root.deleted;
    const back = all.filter((b) => b.root || deletedTogether(b));
    for (const b of back) {
      await admit(q, b.id, 'restoreBranch');
    }

    await markRestored(
      q,
      back.map((b) => b.id),
    );
    return branchInfo(q, h.s, branch);
  });

// Final: a deleted branch (`cascade`: with every branch below it) and all it wrote, as a job of it that ends by removing
// itself; waited for by its id.
export async function purgeBranch(h: Handle, branch: string, o: Cascade & Wait): Promise<Operation> {
  const id = await locked(h, async (q) => {
    const all = await family(q, h.s.project, branch);
    const root = all.find((b) => b.root);
    const ids = all.map((b) => b.id);
    if (!root) {
      throw new EngineError('not_found', `no such branch: ${branch}`);
    }

    if (!root.deleted) {
      throw new EngineError('invalid_state', `${branch} is not deleted: delete it first`);
    }

    const below = all.filter((b) => !b.root);
    if (all.length > 1 && !o.cascade) {
      throw descendants(branch, below, 'pass cascade');
    }

    return admitPurge(q, h.s.project, { branch: root.id, args: { branches: ids } });
  });
  return purging(h.work, id, o);
}
