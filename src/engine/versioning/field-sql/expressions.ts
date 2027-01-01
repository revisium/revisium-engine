// The planner uses an expression index only for a query that spells the expression the same way, so an index and
// the reader it serves both build their text here.

export type KeyType = 'text' | 'number';

/**
 * A field of row data as an index key. `path` is the plugin form (`a.b`, through array items `a[].b`; a row time
 * `#createdAt`); `column` is set when the key reads a column of the version instead of `data`.
 */
export type Key = {
  path: string;
  type: KeyType;
  column?: string;
};

// With three fields and the row id, an index entry stays under the B-tree entry limit.
export const TEXT_WIDTH = 200;

const ROW = 'v.';

const pointer = (path: string) => `'{${path.split('.').join(',')}}'`;

function columnKey(column: string, row: string): string {
  return `(left(${row}${column}, ${TEXT_WIDTH}) collate "C")`;
}

function numberKey(path: string, row: string): string {
  const at = pointer(path);
  return `(case when jsonb_typeof(${row}data #> ${at}) = 'number' then (${row}data #>> ${at})::float8 end)`;
}

// Code-point order, as the query library's jsonpath compares text.
function textKey(path: string, row: string): string {
  return `(left(${row}data #>> ${pointer(path)}, ${TEXT_WIDTH}) collate "C")`;
}

/** `row` is the alias with its dot; the index DDL passes none. */
export function keyExpression(key: Key, row = ROW): string {
  if (key.column) {
    return columnKey(key.column, row);
  }
  if (key.type === 'number') {
    return numberKey(key.path, row);
  }
  return textKey(key.path, row);
}

export function setExpression(path: string, row = ROW): string {
  return `jsonb_path_query_array(${row}data, '$.${path.replaceAll('[]', '[*]')}'::jsonpath)`;
}

export function searchExpression(path: string | undefined, valuesOnly: boolean): string {
  const document = path ? `data #> ${pointer(path)}::text[]` : 'data';
  const filter = valuesOnly ? '["string", "numeric"]' : '["all"]';
  return `jsonb_to_tsvector('simple'::regconfig, ${document}, '${filter}'::jsonb)`;
}
