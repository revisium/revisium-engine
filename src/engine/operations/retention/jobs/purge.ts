import type { StepKind } from '../../../runtime/jobs/index.ts';
import type { Storage } from '../../../runtime/plugin-host/index.ts';
import { dropOrphanIndex, orphanIndex } from '../../../data/indexes/index.ts';
import { dropVersions, purged } from '../store/purge.ts';

// The purge kind: the versions of its branches in chunks, collecting the tables whose catalog rows go; then each
// physical index of a table no catalog version is left of, dropped after the step's commit as a revert drops one; then
// the owners' (contract/storage.ts) and the rest, in one transaction.
export const purge = (storages: Storage[]): StepKind => ({
  async step(q, job, renewal) {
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
    if (ix) {
      return () => dropOrphanIndex(q, ix, renewal.lease);
    }

    for (const s of storages) {
      await s.purged?.(q, { project: args.project, branches: args.branches });
    }

    await purged(q, args.branches, args.project);
    return true;
  },
});
