import sql from 'sql-template-tag';
import type { Q } from '../types.ts';
import { constant, ident } from './fragments.ts';

// Every class is transaction-scoped: a pooler may hand each transaction to another session. 21 is reserved for a file
// key of the files plugin's store. A job's attempt and an index builder hold leases instead.
export const BRANCH_LOCK = 17;

export const PROJECT_LOCK = 22;

export const SETUP_LOCK = 23;

export const advisoryLock = (q: Q, cls: number, key: number) =>
  q.query(sql`select pg_advisory_xact_lock(${constant(cls)}, ${key})`);

// One lock per text key, taken in hash order, so writers never wait on each other in a cycle.
const lockTexts = (q: Q, keys: string[], exclusive: boolean) =>
  q.query(sql`
    select ${ident(`pg_advisory_xact_lock${exclusive ? '' : '_shared'}`)}(h)
    from (select distinct hashtextextended(k, 0) as h from unnest(${keys}::text[]) k order by 1) s
  `);

// A writer takes the branch's key space first (exclusive for a bulk write), then each of its keys.
export const lockBranchKeys = (q: Q, branch: number, exclusive: boolean) => lockTexts(q, [`keys:${branch}`], exclusive);

export const lockRowKeys = (q: Q, branch: number, keys: string[], exclusive: boolean) =>
  lockTexts(
    q,
    keys.map((k) => `keys:${branch}:${k}`),
    exclusive,
  );

// Fork, delete, restore, purge, pin and a squash's deciding step of one project take turns.
export const lockProject = (q: Q, project: number) => advisoryLock(q, PROJECT_LOCK, project);

// `init` waits for any other `init`.
export const setupLock = (q: Q) => advisoryLock(q, SETUP_LOCK, 0);
