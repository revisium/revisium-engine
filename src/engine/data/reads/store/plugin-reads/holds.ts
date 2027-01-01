import sql, { raw } from 'sql-template-tag';
import { keyExpression, setExpression, valuePath } from '../../../../versioning/field-sql/index.ts';

// Version v is a row of table `uid` whose field `path` holds `value` (`many`: one of the values; an array field: in any
// element, one index probe per value), written so its index matches.
export function holds(uid: string, path: string, value: unknown, many = false) {
  const held = valuePath(path).array ? heldInArray(path, value, many) : heldAsKey(path, value, many);

  return sql`v.tbl = ${uid} and ${held}`;
}

function heldInArray(path: string, value: unknown, many: boolean) {
  const elements = raw(setExpression(path));
  if (many) {
    return sql`${elements} @> any(array(select jsonb_build_array(x) from unnest(${value}::text[]) x))`;
  }

  return sql`${elements} @> jsonb_build_array(${value}::text)`;
}

function heldAsKey(path: string, value: unknown, many: boolean) {
  const k = raw(keyExpression({ path, type: 'text' }));
  if (many) {
    return sql`${k} = any(${value}::text[])`;
  }

  return sql`${k} = ${value}::text`;
}
