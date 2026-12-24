// Advisory locks of writers (features/rows/write.ts `lock`): the branch's key space (shared, or exclusive for a bulk write), then
// each key in hash order, so writers never wait on each other in a cycle.
import sql from 'sql-template-tag';
import type { Q } from '../contract/store.ts';
import { constant, ident } from './fragments.ts';

// Advisory lock classes, all transaction-scoped (a pooler may hand each transaction to another session): 17 a branch's
// writers and its fence (versions.ts), 21 a file key (reserved: the files plugin's store), 22 a project, 23 `init` (tx.ts). A job's attempt and an index
// builder hold leases instead (store/jobs.ts).
export const BRANCH_LOCK = 17,
  PROJECT_LOCK = 22,
  SETUP_LOCK = 23;

// Lock `key` of class `cls` for the transaction.
export const advisoryLock = (q: Q, cls: number, key: number) =>
  q.query(sql`select pg_advisory_xact_lock(${constant(cls)}, ${key})`);
// One lock per text key, in hash order (writers never wait on each other in a cycle): shared, or exclusive.
const lockTexts = (q: Q, keys: string[], exclusive: boolean) =>
  q.query(sql`
    select ${ident(`pg_advisory_xact_lock${exclusive ? '' : '_shared'}`)}(h)
    from (select distinct hashtextextended(k, 0) as h from unnest(${keys}::text[]) k order by 1) s
  `);
export const lockBranchKeys = (q: Q, branch: number, exclusive: boolean) => lockTexts(q, [`keys:${branch}`], exclusive);
export const lockRowKeys = (q: Q, branch: number, keys: string[], exclusive: boolean) =>
  lockTexts(
    q,
    keys.map((k) => `keys:${branch}:${k}`),
    exclusive,
  );

// Fork, delete, restore, purge, pin and a squash's deciding step of one project take turns.
export const lockProject = (q: Q, project: number) => advisoryLock(q, PROJECT_LOCK, project);
