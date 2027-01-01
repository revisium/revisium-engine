import sql from 'sql-template-tag';
import type { Q } from '../../../foundation/db/index.ts';
import { noted } from '../../call-context/index.ts';

// A branch deleted or restored with the branches below it (a cascade): one scope fact names them all.
const setDeleted = (q: Q, branches: number[], deleted: boolean) => {
  noted('scope', (k) => ({ project: k.project!, branches }));
  return q.query(sql`update branch set deleted = ${deleted ? sql`now()` : sql`null`} where id = any(${branches})`);
};

export const markDeleted = (q: Q, branches: number[]) => setDeleted(q, branches, true);

export const markRestored = (q: Q, branches: number[]) => setDeleted(q, branches, false);

// A project soft deleted with its live branches (`was` null), or restored with the branches deleted with it (`was`: its time).
const setProjectDeleted = (q: Q, project: number, was: string | null) => {
  noted('scope', () => ({ project }));
  const to = was === null ? sql`now()` : sql`null`;
  return q.query(sql`
    with b as (update branch set deleted = ${to} where project = ${project} and deleted is not distinct from ${was}::timestamptz)
    update project set deleted = ${to} where id = ${project}
  `);
};

export const softDeleteProject = (q: Q, project: number) => setProjectDeleted(q, project, null);

export const softRestoreProject = (q: Q, project: number, deleted: string) => setProjectDeleted(q, project, deleted);
