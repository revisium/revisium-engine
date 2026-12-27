import sql, { raw } from 'sql-template-tag';
import { type Q, constant } from '../../../foundation/db/index.ts';
import type { Enqueue } from '../types.ts';
import { UNFINISHED } from '../states.ts';

// Finished jobs a branch keeps.
const KEEP = 100;

// A keyed job waits for a quiet spell, up to HOLD.
const QUIET = raw(`interval '200ms'`);
const HOLD = raw(`interval '30s'`);

// None when a new job has the key.
export const insertJob = async (q: Q, branch: number, e: Enqueue) => {
  const key = e.key ?? null;
  return (
    await q.query(sql`
      insert into job (branch, kind, key, tables, args, dry, retry_at)
      values (${branch}, ${e.kind}, ${key}, ${e.tables ?? []}, ${e.args ?? {}}, ${!!e.dry},
        now() + case when ${key}::text is null then interval '0' else ${QUIET} end)
      on conflict (branch, key) where state = 'new' do nothing
      returning id
    `)
  ).rows[0];
};

// The new job of the key, its quiet spell moved.
export const quietKeyed = async (q: Q, branch: number, key: string | undefined) =>
  (
    await q.query(sql`
      with w as (
        update job set retry_at = greatest(retry_at, least(now() + ${QUIET}, queued + ${HOLD}))
        where id = (select id from job where branch = ${branch} and key = ${key} and state = 'new' for no key update skip locked)
        returning id
      )
      select id from w
      union all
      select id from job where branch = ${branch} and key = ${key} and state = 'new'
      limit 1
    `)
  ).rows[0];

// The finished jobs beyond KEEP removed; a request's job stays.
export const pruneFinished = (q: Q, branch: number) =>
  q.query(sql`
    delete from job
    where branch = ${branch} and state <> all(${UNFINISHED})
      and id <= (select id from job where branch = ${branch} and state <> all(${UNFINISHED}) order by id desc offset ${constant(KEEP)} limit 1)
      and not exists (select from request where result #>> '{}' = job.id::text)
  `);

// Exact: the Draft's rows have no statistics yet. `orphans`: the tables written in the Draft, whose indexes go at its
// end when no version of them is left.
export const revertJob = async (q: Q, branch: number, rev: string, orphans: string[]) =>
  (
    await q.query(sql`
      insert into job (branch, kind, state, base, seq, total, args)
      values (${branch}, 'revert', 'clean', ${rev}::bigint - 1, ${rev}, (select count(*) from ver where branch = ${branch} and seq = ${rev}),
        ${{ orphans }})
      returning id
    `)
  ).rows[0];

export const dropJob = (q: Q, job: string) => q.query(sql`delete from job where id = ${job}`);
