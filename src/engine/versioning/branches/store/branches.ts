// The SQL of projects and branches: a project with its first branch, the branch list, a fork, the Draft pointers a commit
// moves, and the Draft's migration (`migrated`, `migrated_tables`).
import sql, { type Sql } from 'sql-template-tag';
import { afterCommit, alive } from '../../../operations/retention/store/retention.ts';
import { lockBranchRow, unmerged } from '../../versions/store/versions.ts';
import { FOREVER_SQL, continues } from '../../versions/store/fragments.ts';
import { keyword } from '../../../foundation/db/store/fragments.ts';
import type { Point, Q, Scope } from '../../../foundation/db/store.ts';
import type { BranchInfo } from '../../../foundation/types/types.ts';

// A branch's row.
export const branchRow = (q: Q, branch: number) => q.query(sql`select * from branch where id = ${branch}`);
// The project of a branch.
export const projectOf = async (q: Q, branch: number): Promise<number> => (await branchRow(q, branch)).rows[0].project;

// A project with its first branch `root` (and its lineage row); returns its scope.
export const insertProject = async (q: Q, name: string, root: string): Promise<Scope> =>
  (
    await q.query(sql`
      with p as (
        insert into project (name) values (${name}) returning id
      ),
      b as (
        insert into branch (project, name, head, draft)
        select id, ${root}, 0, nextval('seq') from p
        returning id, project
      )
      insert into lineage
      select id, id, ${FOREVER_SQL} from b
      returning (select project from b)
    `)
  ).rows[0];
export const liveProject = (q: Q, name: string) =>
  q.query(sql`select id from project where name = ${name} and deleted is null`);

// The branches of a project, live or deleted, by name.
export const branchList = (q: Q, project: number, deleted: boolean) =>
  q.query(sql`
    select name, nullif(head, 0)::text as head, forked_from::text as "forkedFrom", deleted from branch
    where project = ${project} and deleted is ${keyword(deleted ? 'not null' : 'null')}
    order by name
  `);
// A branch or project as listed: `deletedAt` once deleted.
export const listed = ({ deleted, ...x }: any) => (deleted ? { ...x, deletedAt: (deleted as Date).toISOString() } : x);
// The branches of a live project (deleted: not_found).
export const branches = (q: Q, s: Scope, deleted = false): Promise<BranchInfo[]> =>
  alive(q, s.project).then(async () => (await branchList(q, s.project, deleted)).rows.map(listed));
export const branchInfo = async (q: Q, s: Scope, name: string) => (await branches(q, s)).find((b) => b.name === name)!;

// Branch `name` forked at `from` (a revision of branch `from.branch`): its lineage is the parent's cut there, plus itself.
export const insertFork = (q: Q, project: number, from: Point, name: string) =>
  q.query(sql`
    with b as (
      insert into branch (project, name, head, draft, forked_from)
      values (${project}, ${name}, ${from.rev}::bigint, nextval('seq'), nullif(${from.rev}::bigint, 0))
      returning id
    )
    insert into lineage
    select b.id, l.ancestor, least(l.upto, ${from.rev}::bigint) from b, lineage l where l.branch = ${from.branch}
    union all
    select b.id, b.id, ${FOREVER_SQL} from b
  `);

// A commit's statement: revision `rev` of `branch` written with its message, then `also`, then its seal and the run of a
// retention policy in force queued (store/retention.ts).
const committing = (branch: number, rev: string, message?: string, also: Sql = sql``) => sql`
  with r as (insert into rev (seq, branch, message) values (${rev}, ${branch}, ${message ?? null})),
  ${also}${afterCommit(branch)}`;

// The Draft of `p` becomes a revision; the branch gets a fresh Draft number (the old one's touches go: requests.ts); its
// seal and the run of a retention policy in force are queued (one insert in the statement, store/retention.ts).
export const commitDraft = (q: Q, p: Point, message?: string) =>
  q.query(sql`
    ${committing(p.branch, p.rev, message, sql`t as (delete from touch where branch = ${p.branch}), `)}
    update branch
    set head = draft, draft = nextval('seq'), sets = '{}', migrated = false
    where id = ${p.branch}
  `);

// A partial commit: the branch row locked, its revision R written (its seal and a policy's run queued), Head moved to R.
export const lockBranch = lockBranchRow;
export const insertRev = (q: Q, branch: number, r: string, message?: string) =>
  q.query(sql`${committing(branch, r, message)} select`);
export const moveHead = (q: Q, branch: number, r: string, inMigration: boolean) =>
  q.query(sql`update branch set head = ${r}, migrated = migrated and not ${inMigration} where id = ${branch}`);

// The Draft's migration: taken (refused when held: no row), held with its tables (a merge's: as given), dropped by a
// partial revert; whether the Draft holds one or any version (an import's admission).
export const takeMigration = (q: Q, branch: number) =>
  q.query(sql`update branch set migrated = true where id = ${branch} and not migrated`);
export const holdMigration = (q: Q, branch: number, joins: boolean, tables: string[]) =>
  q.query(sql`
    update branch
    set migrated_tables = case
        when ${joins} and migrated then array(select distinct unnest(migrated_tables || ${tables}::uuid[]))
        else ${tables}::uuid[]
      end,
      migrated = true
    where id = ${branch}
  `);
export const setMigratedTables = (q: Q, branch: number, uids: string[]) =>
  q.query(sql`update branch set migrated_tables = ${uids} where id = ${branch}`);
export const dropMigration = (q: Q, branch: number) =>
  q.query(sql`update branch set migrated = false where id = ${branch}`);
export const draftEdited = async (q: Q, p: Point): Promise<boolean> =>
  (
    await q.query(sql`
      select migrated or exists (select from ver where branch = ${p.branch} and seq = ${p.rev}) as edited
      from branch
      where id = ${p.branch}
    `)
  ).rows[0].edited;

// The switch: the Draft is G, continuing D (versions keep their tokens), its touches go.
export const switchDraft = (q: Q, branch: number, base: string, seq: string) =>
  q.query(sql`
    with t as (delete from touch where branch = ${branch}),
    c as (${continues(seq, branch, base)})
    update branch set draft = ${seq} where id = ${branch}
  `);
// A full revert: the Draft gets the number below its own; it holds no migration, no set.
export const revertDraft = (q: Q, branch: number) =>
  q.query(sql`update branch set draft = draft - 1, migrated = false, sets = '{}' where id = ${branch}`);
// The old Draft's touches and whole merges go, and what it owed.
export const forgetDraft = (q: Q, branch: number) =>
  q.query(sql`
    with t as (delete from touch where branch = ${branch}),
    m as (${unmerged(branch)})
    delete from stale where branch = ${branch}
  `);
