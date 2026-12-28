import type { Paging, Path, Select } from './rows.ts';
import type { LogEntry } from './schemas.ts';
import type { Dry } from './writes.ts';

export type Change = {
  table: string;
  id?: string;
  kind: 'added' | 'removed' | 'changed';
  renamedFrom?: string;
  modified: boolean;
};

export type DiffCounts = { added: number; removed: number; changed: number };

export type DiffSummary = {
  total: DiffCounts;
  tables: Record<string, DiffCounts & { table?: Change['kind'] | 'replaced' }>;
};

export type CompareOptions = Paging & { tables?: string[] };

export type Origin = 'authored' | 'formula' | 'migration' | 'removal' | 'unknown';

export type FieldChange = { path: Path; before?: unknown; after?: unknown; origin?: Origin };

export type RowChange = {
  table: string;
  id?: string;
  kind: 'added' | 'removed' | 'changed';
  renamedFrom?: string;
  fields: FieldChange[];
  note?: { before: unknown; after: unknown };
  steps?: LogEntry[];
  diverged?: true;
};

export type HistoryEntry = Select & {
  rev: string | null;
  draft: boolean;
  branch: string;
  committedAt: string | null;
  kind?: 'added' | 'changed' | 'removed';
  renamedFrom?: string;
  changedFields?: Path[];
  rows?: number;
  log?: LogEntry[];
};

export type HistoryOptions = Paging & { id?: string; fields?: boolean; rowCounts?: boolean };

export type ChangeSetInfo = { name: string; select: Select[]; changes: Change[] };

export type CommitOptions = { select?: Select[]; message?: string } & Dry;

export type Resolution = Select & { take: 'ours' | 'theirs' };

export type MergeOptions = { select?: Select[]; resolve?: Resolution[]; allowLoss?: boolean };
