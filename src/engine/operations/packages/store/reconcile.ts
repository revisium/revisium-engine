import sql from 'sql-template-tag';
import { lineageJoin } from '../../../versioning/versions/index.ts';
import type { Q } from '../../../foundation/db/index.ts';
import type { Job } from '../../../runtime/jobs/index.ts';
import { atD, ofG, unmatched } from './fragments.ts';

// Package rows whose uid a row of another table of the target holds.
export const ofOtherTable = async (q: Q, job: Job, tbl: string): Promise<{ id: string }[]> =>
  (
    await q.query(sql`
      select g.id from ver g
      where ${ofG(job, tbl)} and exists (select from ver o where o.uid = g.uid and o.tbl <> g.tbl)
      limit 10
    `)
  ).rows;

// Adoption: a package row with no version below re-keyed onto the unmatched Draft row holding its id (its uid and `created`).
export const adopt = async (q: Q, job: Job, tbl: string): Promise<{ uid: string }[]> =>
  (
    await q.query(sql`
      update ver g set uid = o.uid, created = o.created
      from ver o
      where ${ofG(job, tbl)} and o.tbl = ${tbl} and o.id = g.id and ${atD(job)} and ${unmatched(job)}
        and not exists (select from ver w ${lineageJoin('w', { branch: job.branch, rev: job.base })} where w.uid = g.uid)
      returning g.uid
    `)
  ).rows;

// Package rows whose id an unmatched Draft row holds.
export const clashing = async (q: Q, job: Job, tbl: string): Promise<{ id: string }[]> =>
  (
    await q.query(sql`
      select g.id
      from ver g
      join ver o on o.tbl = ${tbl} and o.id = g.id and o.uid <> g.uid and ${atD(job)}
      where ${ofG(job, tbl)} and ${unmatched(job)}
      limit 10
    `)
  ).rows;

// Mirror: up to `limit` Draft rows no package row matches.
export const onlyTarget = async (q: Q, job: Job, tbl: string, limit: number): Promise<{ uid: string; id: string }[]> =>
  (
    await q.query(sql`
      select o.uid, o.id from ver o
      where o.tbl = ${tbl} and o.id is not null and ${atD(job)} and ${unmatched(job)}
      limit ${limit}
    `)
  ).rows;
