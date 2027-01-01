import type pg from 'pg';
import { lockProject, point, SNAPSHOT, transaction, type Q, type Scope } from '../../foundation/db/index.ts';
import type { Work as Control } from '../../runtime/jobs/index.ts';
import { writeTransaction } from '../../versioning/call-context/index.ts';
import { alive } from '../../versioning/branches/index.ts';

export type Work = Pick<Control, 'operation' | 'gone'>;

export type Handle = { db: pg.Pool; work: Work; s: Scope };

// Under the project lock, in a live project (deleted: not_found), so the calls that name no branch are refused there too.
export const locked = <T>({ db, s }: Handle, fn: (q: Q) => Promise<T>) =>
  writeTransaction(db, async (c) => {
    await lockProject(c, s.project);
    await alive(c, s.project);
    return fn(c);
  });

export const read = <T>({ db }: Handle, fn: (q: Q) => Promise<T>) => transaction(db, fn, SNAPSHOT);

export const branchId = async (q: Q, s: Scope, branch: string) => (await point(q, s, { branch, at: 'head' })).branch;
