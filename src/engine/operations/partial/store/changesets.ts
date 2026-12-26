// The SQL of change sets (../changesets.ts): the sets of a branch's Draft, kept on its row (`branch.sets`: name -> items).
import sql, { raw } from 'sql-template-tag';
import { visibleAt, type Reader } from '../../../versioning/versions/store/fragments.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';

// The Draft's sets, with the rows that left them (`leaveSets`).
export const setsOf = (q: Q, branch: number) =>
  q.query(sql`
    select head, draft, sets, array(select uid from set_left l where l.branch = b.id and l.draft = b.draft) as left
    from branch b where id = ${branch}`);
// The stored sets hold no row that left them: the marks go.
export const storeSets = (q: Q, branch: number, sets: object) =>
  q.query(
    sql`with gone as (delete from set_left where branch = ${branch}) update branch set sets = ${sets} where id = ${branch}`,
  );
const state = (v: 'd' | 'h', at: Reader) =>
  sql`coalesce((select jsonb_build_array(${raw(v)}.id, ${raw(v)}.data) from ver ${raw(v)} where ${raw(v)}.uid = x.u and ${visibleAt(v, at)}), '[null, null]')`;
// At the end of every write of Draft `p`: its set rows that are no longer a change (their Draft id and data are the Head's,
// or an added row is removed) are marked as left.
export const leaveSets = (q: Q, p: Point) =>
  q.query(sql`
  insert into set_left (branch, draft, uid)
  select ${p.branch}, ${p.rev}, x.u
  from branch b, jsonb_each(b.sets) s, jsonb_to_recordset(s.value) x(u uuid)
  where b.id = ${p.branch} and b.draft = ${p.rev} and x.u is not null and ${state('d', p)} = ${state('h', { branch: p.branch, rev: sql`b.head` })}
  on conflict do nothing`);
