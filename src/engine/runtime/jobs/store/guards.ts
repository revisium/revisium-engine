// The guard table's reads, and what a Draft owes (`stale`).
import sql, { type Sql } from 'sql-template-tag';
import type { Q } from '../../../foundation/db/index.ts';
import { UNFINISHED } from '../states.ts';
import { UNGUARDED, UPKEEP_KINDS } from './literals.ts';

// Jobs in `states`, of `kinds` (null: any), of no kind in `except`.
type Which = { states: string[]; kinds: string[] | null; except: Sql };

// `kinds` null: any but maintenance.
export const firstJobIn = (q: Q, b: number, states: string[], kinds: string[] | null) =>
  firstJob(q, [b], { states, kinds, except: UNGUARDED });

const firstJob = async (q: Q, branches: number[], { states, kinds, except }: Which) =>
  (
    await q.query(sql`
      select id, state from job
      where branch = any(${branches}) and state = any(${states}) and kind = any(coalesce(${kinds}, array[kind])) and kind <> all(${except})
      order by id limit 1
    `)
  ).rows[0] as { id: string; state: string } | undefined;

// The first unfinished job of these branches that is not upkeep.
export const firstUnfinishedNonUpkeepJob = (q: Q, branches: number[]) =>
  firstJob(q, branches, { states: UNFINISHED, kinds: null, except: UPKEEP_KINDS });

export const staleTables = async (q: Q, b: number) =>
  (await q.query(sql`select tbl from stale where branch = ${b}`)).rows as { tbl: string }[];

// Whether the Draft holds a migration, and a migration job not run yet (its id).
export const migrationHeld = async (q: Q, b: number) =>
  (
    await q.query(sql`
      select migrated, (select id from job where branch = ${b} and kind in ('migrate', 'upgrade') and not dry and state in ('new', 'run') limit 1) as job
      from branch
      where id = ${b}
    `)
  ).rows[0] as { migrated: boolean; job: string | null };

// A recompute job failed: the Draft owes its tables; one switched: it owes them no more.
export const owe = (q: Q, branch: number, tables: string[]) =>
  q.query(sql`insert into stale select ${branch}, unnest(${tables}::uuid[]) on conflict do nothing`);

export const settle = (q: Q, branch: number, tables: string[]) =>
  q.query(sql`delete from stale where branch = ${branch} and tbl = any(${tables}::uuid[])`);
