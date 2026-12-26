import sql from 'sql-template-tag';
import { EngineError, type At } from '../../types/types.ts';
import type { Point, Q, Scope } from '../types.ts';
import { ident, revNumber } from './fragments.ts';

// Inside project `s` only: another project's revision is not found, nor one of a deleted branch.
export async function point(q: Q, s: Scope, at: At): Promise<Point> {
  const { rows } = 'rev' in at ? await q.query(revisionPoint(s, at.rev)) : await q.query(branchPoint(s, at));
  if (!rows[0]) {
    throw new EngineError('not_found', `no such revision: ${JSON.stringify(at)}`);
  }
  return rows[0];
}

const revisionPoint = (s: Scope, rev: string) => sql`
          select r.branch, r.seq as rev
          from rev r
          join branch b on b.id = r.branch
          where r.seq = ${revNumber(rev)} and b.project = ${s.project} and b.deleted is null
        `;

const branchPoint = (s: Scope, at: Exclude<At, { rev: string }>) => sql`
          select id as branch, ${ident(at.at === 'draft' ? 'draft' : 'head')} as rev
          from branch
          where project = ${s.project} and name = ${at.branch} and deleted is null
        `;
