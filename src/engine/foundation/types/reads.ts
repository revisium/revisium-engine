import type { OrderByConditions, WhereConditionsTyped } from '@revisium/prisma-pg-json';
import type { HostOption, Paging, Path, ReadRow, RowTimes } from './rows.ts';

type Fields = { id: 'string'; data: 'json'; createdAt: 'string'; updatedAt: 'string' };

export type Query = {
  where?: WhereConditionsTyped<Fields>;
  orderBy?: OrderByConditions<Fields> | OrderByConditions<Fields>[];
  take?: number;
  after?: string;
};

export type SearchOptions = Paging & HostOption & { tables?: string[] };

export type Hit = ReadRow & { table: string };

export type FindOptions = Paging & { tables?: string[]; where?: Query['where'] };

export type Found = { table: string; id: string; version: string; path: Path; value: unknown } & RowTimes;

export type Backlink = { table: string; id: string; path: Path };

export type BacklinkCount = { table: string; path: Path; rows: number };

export type LinkFrom = { path: Path; table: string; id: string };

type IndexState = { state: 'ready' | 'building' | 'failed'; job?: string };

export type IndexInfo = IndexState & ({ kind: 'search' } | { fields: string[][]; implicit?: true });
