import sql, { join, raw, type Sql } from 'sql-template-tag';
import { constant } from '../../../foundation/db/index.ts';
import { TEXT_WIDTH, type Key } from '../../../versioning/field-sql/index.ts';
import { BOUND, ops, type Cond } from '../query/admission/conditions.ts';
import { indexKey } from './sort.ts';

export type Keyed = { key: Key; cond: Cond };

const image = (k: Key, v: unknown) =>
  k.type === 'number' ? sql`${Number(v)}::float8` : sql`left(${String(v)}, ${constant(TEXT_WIDTH)}) collate "C"`;

// The key is a total, monotone image of the value.
export const impliedBounds = (equal: Keyed[], ranged: Keyed[]): Sql =>
  join(
    [
      ...equal.map(({ key, cond }) => sql`${indexKey(key)} = ${image(key, cond.equals)}`),
      ...ranged.flatMap(({ key, cond }) =>
        ops(cond).map((o) => sql`${indexKey(key)} ${raw(BOUND[o])} ${image(key, cond[o])}`),
      ),
      sql`true`,
    ],
    ' and ',
  );
