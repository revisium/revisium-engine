import { parseJsonPath } from '@revisium/prisma-pg-json';
import { plain } from '../../../foundation/row-data/index.ts';
import { TIMES } from '../../../versioning/field-sql/index.ts';

// A `find` reads values, which have no times.
export const VALUE_FIELDS = ['id', 'data'];

export const ROW_FIELDS = [...VALUE_FIELDS, ...TIMES];

export const LOGIC = ['AND', 'OR', 'NOT'];

export const DIRECTIONS = ['asc', 'desc'];

export const directionOf = (x: any) => (plain(x) ? (x.direction ?? 'asc') : x);

export function pathSegments(path: string | string[] | undefined): string[] {
  if (Array.isArray(path)) {
    return path;
  }
  if (!path) {
    return [];
  }

  return parseJsonPath(path);
}
