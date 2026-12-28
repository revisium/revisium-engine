import type { LogOp } from '../../../foundation/types/index.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';
import { seen } from '../../../versioning/versions/index.ts';
import { transform } from './transform/transform.ts';

type Rows = string | string[] | Record<string, unknown>;

export type Replaying = { ops: LogOp[]; rows: Rows; text?: boolean };

// `data` is the row as JSON text when `text` is set (no JSON round trip: a number keeps its digits).
export type Replayed<D = unknown> = { k: string; id: string | null; data: D; bad: boolean; lost: boolean };

const IN_MEMORY =
  'select null::uuid as uid, x.key as k, null::text as id, x.value as data, false as pending from jsonb_each($3::jsonb) x';

// Text, not an `sql` template (a named exception, as the generation's `copy`): the transform is SQL text generated with
// its literals, and refers to the statement's parameters by number ($1 the branch, $2 the Draft).
export function replay(q: Q, p: Point, r: Replaying & { text: true }): Promise<Replayed<string>[]>;
export function replay(q: Q, p: Point, r: Replaying): Promise<Replayed[]>;
export async function replay(q: Q, p: Point, r: Replaying): Promise<Replayed<unknown>[]> {
  const { out, joins, bad, lost, fns } = transform(r.ops);
  for (const f of fns) {
    await q.query(f);
  }

  const { rows } = await q.query(
    `select s.k, s.id, ${out}${r.text ? '::text' : ''} as data, ${bad.join(' or ') || 'false'} as bad,
      s.pending and (${lost.join(' or ') || 'false'}) as lost
    from (${sourceOf(r.rows)}) s
    ${joins}
    where $1::int is not null and $2::bigint is not null`,
    [p.branch, p.rev, parameterOf(r.rows)],
  );
  return rows;
}

function isInMemory(rows: Rows): rows is Record<string, unknown> {
  return typeof rows === 'object' && !Array.isArray(rows);
}

function sourceOf(rows: Rows): string {
  if (isInMemory(rows)) {
    return IN_MEMORY;
  }

  const by = typeof rows === 'string' ? 'v.tbl = $3::uuid' : 'v.uid = any($3::uuid[])';
  return `select v.uid, v.uid::text as k, v.id, v.data, v.seq = $2 as pending from ver v where ${by} and ${seen('v', '$1', '$2')}`;
}

function parameterOf(rows: Rows): unknown {
  if (isInMemory(rows)) {
    return JSON.stringify(rows);
  }

  return rows;
}
