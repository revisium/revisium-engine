import type pg from 'pg';
import { EngineError, type CommitOptions, type Revision } from '../../foundation/types/index.ts';
import { point } from '../../foundation/db/index.ts';
import { admittedExclusively } from '../../runtime/draft-states/index.ts';
import { noted, writeTransaction } from '../../versioning/call-context/index.ts';
import { commitDraft } from '../../versioning/branches/index.ts';
import { hasChanges } from '../../versioning/versions/index.ts';
import { newest, part } from './commit-or-revert-part.ts';
import type { Handle, Locked, Uses } from './types.ts';

// The Draft becomes a revision by getting a rev row, with the message if any; the branch gets a fresh Draft number. A
// Draft equal to Head (net) is refused, no_changes; a message above 2,048 bytes, invalid_data (db pg-errors.ts). With a
// selection: only the selected part (partial). Returns the new revision (dry: the one it would make, nothing kept).
export function commit({ engine, s }: Handle, branch: string, o: CommitOptions = {}): Promise<Revision> {
  const { select } = o;
  return writeTransaction(
    engine.db,
    async (q) => {
      const draft = { s, branch, p: await admittedExclusively(q, s, branch, 'commit') };
      if (select) {
        return part(engine, q, draft, { select, op: 'commit', message: o.message }) as Promise<Revision>;
      }

      return commitAll(engine, q, draft, o);
    },
    o.dry,
  );
}

async function commitAll(engine: Uses, q: pg.PoolClient, { s, branch, p }: Locked, o: CommitOptions) {
  const head = await point(q, s, { branch, at: 'head' });
  if (!(await hasChanges(q, head, p))) {
    throw new EngineError('no_changes', `the Draft of ${branch} equals its Head`);
  }

  for (const pl of engine.plugins) {
    await pl.beforeCommit?.(engine.ctxOf(q, p));
  }

  await commitDraft(q, p, engine.afterCommit(p.branch), o.message);
  noted('commit', () => ({ branch: p.branch, rev: p.rev, parent: head.rev }));
  return newest(q, s, branch);
}
