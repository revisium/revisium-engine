import type pg from 'pg';
import { EngineError, type Paging, type Revision, type RevisionInfo } from '../../foundation/types/types.ts';
import { readPage } from '../../foundation/kit/page.ts';
import { type Q, type Scope, point } from '../../foundation/db/index.ts';
import { revisionBefore } from './cursor.ts';
import { revisionRow, revisionRows } from './store/revisions.ts';

export async function revisionsOf(db: pg.Pool, s: Scope, branch: string, o: Paging = {}) {
  const read = (n: number) => revisions(db, s, branch, { limit: n, after: o.after });
  return readPage(o.limit, read, (r) => r.rev);
}

export async function revisions(q: Q, s: Scope, branch: string, page: Paging & { limit: number }): Promise<Revision[]> {
  const b = await point(q, s, { branch, at: 'head' });
  const rows = await revisionRows(q, b, { before: revisionBefore(page), limit: page.limit });
  return rows.map(listed);
}

export async function revisionOf(q: Q, rev: string, s?: Scope): Promise<RevisionInfo & { project: string }> {
  const row = await revisionRow(q, rev, s);
  if (!row) {
    throw new EngineError('not_found', `no such revision: ${rev}`);
  }

  const { next, ...r } = listed(row);
  return next ? { ...r, next } : r;
}

function listed({ at, given, ...r }: any) {
  return { ...r, committedAt: at.toISOString(), ...given };
}
