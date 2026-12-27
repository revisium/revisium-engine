// Locks on a branch's row, taken by writers and by the jobs that wait for them.
import sql from 'sql-template-tag';
import {
  BRANCH_LOCK,
  advisoryLock,
  constant,
  keyword,
  type Point,
  type Q,
  type Scope,
} from '../../../foundation/db/index.ts';

// The branch row `for share` (`exclusive`: `for update`), the shared advisory lock first: a job's `fence` queues fairly
// behind the writers in flight and ahead of later ones. Its Draft, if the branch is live.
export async function lockedDraft(q: Q, s: Scope, branch: string, exclusive: boolean): Promise<Point | undefined> {
  const { rows } = await q.query(sql`
    with a as (
      select id, pg_advisory_xact_lock_shared(${constant(BRANCH_LOCK)}, id)
      from branch
      where project = ${s.project} and name = ${branch}
    )
    select b.id as branch, b.draft as rev
    from branch b
    join a on a.id = b.id
    where b.deleted is null
    for ${keyword(exclusive ? 'update' : 'share')} of b
  `);
  return rows[0];
}

// A branch's row locked against every other writer.
export const lockBranch = (q: Q, branch: number) =>
  q.query(sql`select id, head, draft, migrated, migrated_tables from branch where id = ${branch} for update`);

export const shareBranch = (q: Q, branch: number) => q.query(sql`select from branch where id = ${branch} for share`);

// How long a job's step waits for the writers in flight.
export const SHORT = '50ms';

export const LONG = '1s';

// Waits for the writers in flight and holds new ones back until the transaction ends; gives up after `timeout`.
export async function fence(q: Q, branch: number, timeout: string) {
  await q.query(sql`select set_config('lock_timeout', ${timeout}, true)`);
  await advisoryLock(q, BRANCH_LOCK, branch);
  await lockBranch(q, branch);
  await q.query(sql`set local lock_timeout = 0`);
}
