// Walking a run of revisions in chunks (the squash sweep, the seal, a job's cleanup): a group, its next page, its advance.
// The chunk sizes of jobs, and a pass's next page.
import sql, { join } from 'sql-template-tag';
import { MAX_UID } from '../../../versioning/versions/store/versions.ts';
import { constant, ident, keyword } from '../../../foundation/db/store/fragments.ts';

export const CHUNK = 1000;
export const JOB_CHUNK = 2000; // rows per pass step and per drain (jobs.ts)
export const SWEEP = 1000; // rows per sweep or clean step

// A pass's next page: the first takes every id ('' is the least in code point order), the next ones the ids after the cursor.
export const from = (job: { cursor: string | null }) => (job.cursor === null ? '>=' : '>');
export type Group = { lo: string; hi: string; pass: number; cursor: string[] | null; walked?: boolean }; // a run of removed revisions, hi the kept one after

// A chunk of a group of branch `branch` as the CTE `n`: the next CHUNK versions of the branch written in (lo, hi], in the
// order of an index (pass 0: rows by (seq, tbl, id); pass 1: tombstones by (seq, uid)); `counted`: the columns of its size
// `n` and cursor `last`, which `walked` reads.
export function page(branch: number, g: Group) {
  const key = ident(g.pass ? 'uid' : 'tbl, id'),
    after = g.cursor ?? (g.pass ? [g.lo, MAX_UID] : [g.lo, MAX_UID, '']), // past a whole revision
    last = sql`(select json_build_array(seq::text, ${key}) from n order by (seq, ${key}) desc limit 1) as last`;
  return {
    n: sql`n as (
      select uid, seq${ident(g.pass ? '' : ', tbl, id')}
      from ver
      where branch = ${branch} and id is ${keyword(g.pass ? '' : 'not ')}null and (seq, ${key}) > (${join(after)}) and seq <= ${g.hi}
      order by seq, ${key}
      limit ${constant(CHUNK)}
    )`,
    counted: sql`(select count(*) from n)::int as n, ${last}`,
  };
}
// A chunk's size and the cursor after it (null: a short chunk, the pass is walked).
export const walked = (r: { n: number; last: string[] }) => ({ n: r.n, cursor: r.n < CHUNK ? null : r.last });

// A group's position after a chunk that returned `cursor`: the next chunk, the second pass, or (false) walked.
export function advance(g: Group, cursor: string[] | null): boolean {
  const passWalked = cursor === null,
    secondPass = g.pass === 1;
  if (passWalked && secondPass) return false;
  Object.assign(g, passWalked ? { pass: 1, cursor: null } : { cursor });
  return true;
}
