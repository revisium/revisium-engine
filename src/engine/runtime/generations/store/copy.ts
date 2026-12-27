import { BULK_OFF, BULK_ON, INSERT_VERSION, ON_VERSION_CONFLICT, seen } from '../../../versioning/versions/index.ts';
import type { Q } from '../../../foundation/db/index.ts';
import type { Copy } from '../types.ts';
import { JOB_CHUNK, from } from './chunks.ts';
import type { Gen, Paged } from './points.ts';

// The Draft rows of a table (as at D) chosen by `by`, its parameters from $5 on.
type Chosen = { tbl: string; by: string; params: unknown[] };

// Written at G through `spec` (as they are without one), in one statement. Returns the rows read, the last id, ids
// `spec` cannot take, counts.
async function copy(q: Q, job: Gen, rows: Chosen, spec?: Copy) {
  for (const f of spec?.fns ?? []) {
    await q.query(f);
  }
  await q.query(BULK_ON);
  const {
    rows: [r],
  } = await q.query(copyText(rows.by, spec), [job.branch, job.base, rows.tbl, job.seq, ...rows.params]);
  await q.query(BULK_OFF);
  return r;
}

// `s.data` as it is without one.
function transformOf(spec?: Copy) {
  const { joins = '', out = 's.data', bad = [], count = [] } = spec ?? {};
  return { joins, out, bad: bad.join(' or ') || 'false', count };
}

const heldAtG = (uid: string) => `exists (select from ver g where g.uid = ${uid} and g.branch = $1 and g.seq = $4)`;

// Text, not an `sql` template (a named exception): the transform of `spec` is SQL text generated with its literals,
// and refers to the statement's parameters by number ($1 the branch, $2 D, $3 the table, $4 G).
function copyText(by: string, spec?: Copy): string {
  const { joins, out, bad, count } = transformOf(spec);
  const fresh = spec?.fresh ? `and not ${heldAtG('v.uid')}` : '';
  const changed = spec?.changed ? `where t.out is distinct from t.data or ${heldAtG('t.uid')}` : '';
  return `with s as (
      select v.uid, v.id, v.data, v.note, v.created, v.updated
      from ver v
      where v.tbl = $3 and ${seen('v', '$1', '$2')} ${fresh} and ${by}
    ),
    t as (
      select s.uid, s.id, s.data, s.note, s.created, s.updated, ${out} as out, ${bad} as bad,
        ${spec?.lost ?? 'false'} as lost ${count.map((x, i) => `, ${x} as c${i}`).join('')}
      from s
      ${joins}
    ),
    w as (
      ${INSERT_VERSION.text}
      select $3, uid, $4, $1, id, out, note, created, updated from t ${changed}
      ${ON_VERSION_CONFLICT.text}, created = excluded.created, updated = excluded.updated
    )
    select count(*)::int as n, max(id) as last, coalesce(array_agg(id order by id) filter (where bad), '{}') as bad,
      coalesce(array_agg(id) filter (where lost), '{}') as lost,
      array[${count.map((_, i) => `count(*) filter (where c${i})::int`).join(', ')}]::int[] as counts
    from t`;
}

// A transform pass's page: the next Draft rows of `tbl` after the job's cursor, in id order.
export const copyPage = (q: Q, job: Paged, tbl: string, spec?: Copy) =>
  copy(q, job, { tbl, by: `v.id ${from(job)} $5 order by v.id limit ${JOB_CHUNK}`, params: [job.cursor ?? ''] }, spec);

// Rows of table `tbl` a user wrote at D meanwhile.
export const copyRows = (q: Q, job: Gen, { tbl, uids }: { tbl: string; uids: string[] }, spec?: Copy) =>
  copy(q, job, { tbl, by: 'v.uid = any($5::uuid[])', params: [uids] }, spec);
