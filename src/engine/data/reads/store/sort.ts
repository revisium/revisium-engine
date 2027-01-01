import { raw } from 'sql-template-tag';
import { keyExpression, type Key } from '../../../versioning/field-sql/index.ts';
import { keyedSort } from '../query/sorts.ts';
import { librarySort, type SortPart } from './library.ts';

// Literal JSON paths from the schema, so that the index matches.
export const indexKey = (k: Key, v?: string) => raw(keyExpression(k, v));

export function sortParts(schema: object, o: object): SortPart[] {
  const keyed = keyedSort(schema, o);
  if (!keyed) {
    return librarySort(o);
  }

  return [{ expression: indexKey(keyed.key), direction: keyed.direction }];
}
