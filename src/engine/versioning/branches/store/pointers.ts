// The Head and Draft pointers of a branch: a commit, a partial commit's revision and Head, a job's switch, a full revert.
import sql, { type Sql } from 'sql-template-tag';
import type { Point, Q } from '../../../foundation/db/index.ts';
import { touchesGone } from '../../call-context/index.ts';
import { continues, unmerged } from '../../versions/index.ts';

// A commit's statement: revision `p` written with its message, then `rest` (the caller's CTEs: what the commit also
// queues, in the same statement).
const committing = (p: Point, message: string | undefined, rest: Sql) => sql`
  with r as (insert into rev (seq, branch, message) values (${p.rev}, ${p.branch}, ${message ?? null})),
  ${rest}`;

// The Draft of `p` becomes a revision with `after` in its statement; the branch gets a fresh Draft number, the old
// one's touches go.
export const commitDraft = (q: Q, p: Point, after: Sql, message?: string) =>
  q.query(sql`
    ${committing(p, message, sql`t as (${touchesGone(p.branch)}), ${after}`)}
    update branch
    set head = draft, draft = nextval('seq'), sets = '{}', migrated = false
    where id = ${p.branch}
  `);

// A partial commit: its revision `p` written with `after` in its statement, then Head moved to it.
export const insertRev = (q: Q, p: Point, after: Sql, message?: string) =>
  q.query(sql`${committing(p, message, after)} select`);
export const moveHead = (q: Q, branch: number, r: string, inMigration: boolean) =>
  q.query(sql`update branch set head = ${r}, migrated = migrated and not ${inMigration} where id = ${branch}`);

// The switch: the Draft is G, continuing D (versions keep their tokens), its touches go.
export const switchDraft = (q: Q, branch: number, base: string, seq: string) =>
  q.query(sql`
    with t as (${touchesGone(branch)}),
    c as (${continues(seq, branch, base)})
    update branch set draft = ${seq} where id = ${branch}
  `);

// A full revert: the Draft gets the number below its own; it holds no migration, no set.
export const revertDraft = (q: Q, branch: number) =>
  q.query(sql`update branch set draft = draft - 1, migrated = false, sets = '{}' where id = ${branch}`);

// The old Draft's touches and whole merges go, and what it owed.
export const forgetDraft = (q: Q, branch: number) =>
  q.query(sql`
    with t as (${touchesGone(branch)}),
    m as (${unmerged(branch)})
    delete from stale where branch = ${branch}
  `);
