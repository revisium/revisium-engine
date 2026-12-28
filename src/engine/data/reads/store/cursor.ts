import sql, { type Sql } from 'sql-template-tag';
import { keysetCondition, type SortPart } from './library.ts';

// After the cursor row in (sort values…, id) order, the id in the direction of the last sort; a one-part sort as
// index bounds, each part its own statement in page order.
export function pastCursor(parts: SortPart[], [...values]: unknown[], dir: string): Sql[] {
  if (parts.length === 1) {
    return pastOne(parts[0].expression, values, dir);
  }
  const id = values.pop() as string;

  return [keysetCondition(parts, values, id, dir)];
}

// The non-null keys past it as one row comparison, the null group (last ascending, first descending) by id.
function pastOne(k: Sql, [value, id]: unknown[], direction: string): Sql[] {
  if (direction === 'ASC') {
    if (value === null) {
      return [sql`${k} is null and ${sql`v.id > ${id}`}`];
    }
    return [sql`(${k}, v.id) > (${value}, ${id})`, sql`${k} is null`];
  }
  if (value === null) {
    return [sql`${k} is null and ${sql`v.id < ${id}`}`, sql`${k} is not null`];
  }

  return [sql`(${k}, v.id) < (${value}, ${id})`];
}
