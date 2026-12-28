import sql, { empty, join, raw, type Sql } from 'sql-template-tag';
import {
  buildKeysetCondition,
  configurePrisma,
  generateOrderByParts,
  generateWhere,
  type CursorValue,
  type OrderByConditions,
  type OrderByPart,
} from '@revisium/prisma-pg-json';
import { EngineError } from '../../../foundation/types/index.ts';
import { asUnsupported } from '../query/unsupported.ts';

// The library builds Prisma.Sql objects; the shim is sql-template-tag, the package Prisma's Sql was taken from: same
// sql/raw/join/empty, and `.text` / `.values` are what pg takes.
configurePrisma({ sql, raw, join, empty });

const FIELDS = { id: 'string', data: 'json', created: 'string', updated: 'string' } as const;

export type SortPart = { expression: Sql; direction: string };

// Also a bulk change's filter.
export const whereSql = (where: object = {}): Sql =>
  asUnsupported(() => generateWhere({ where, fieldConfig: FIELDS, tableAlias: 'v' }));

// The library leaves out a sort it cannot build.
export function librarySort(o: object): SortPart[] {
  const parts = asUnsupported(() =>
    generateOrderByParts({ tableAlias: 'v', orderBy: [o as OrderByConditions], fieldConfig: FIELDS }),
  );
  if (parts.length === 0) {
    throw new EngineError('unsupported', `query: the query library cannot sort by ${JSON.stringify(o)}`);
  }

  return parts;
}

// Nulls last ascending, first descending, as the order by puts them.
export const keysetCondition = (parts: SortPart[], values: unknown[], id: string, dir: string): Sql =>
  buildKeysetCondition(parts as OrderByPart[], values as CursorValue[], id, sql`v.id`, dir as 'ASC' | 'DESC');
