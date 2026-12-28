import type { ErrorCode } from './errors.ts';
import type { Paging, Select } from './rows.ts';
import type { Cast, LogOp } from './schemas.ts';
import type { Dry, Operation, Wait } from './writes.ts';

export type JobsOptions = Paging & { finished?: boolean };

type RowJobKind = 'patchMany' | 'removeMany' | 'recompute';

type JobError = { code: ErrorCode; message: string; subjects: Select[] };

export type JobInfo = Operation & {
  job: string;
  kind: 'migrate' | 'upgrade' | RowJobKind | 'revert' | 'index' | 'import' | 'apply' | 'squash' | 'purge';
  dry: boolean;
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  phase?: 'start' | 'scan' | 'sweep' | 'clean' | 'step';
  tables: string[];
  progress: {
    pass: string;
    scanned: number;
    applied: number;
    dirty: number;
    total: number;
    eta?: number;
  };
  error?: JobError;
  retry?: { count: number; error: JobError };
};

export type ApplyOptions = Wait & Cast & Dry & { rowsOf?: string[]; mirror?: boolean };

export type ApplyResult = {
  catalog: {
    name: string;
    change: 'none' | 'changed' | 'added' | 'removed';
    by?: 'uid' | 'name';
    renamedFrom?: string;
    ops: LogOp[];
  }[];
  rows: Record<string, { lines: number; added: number; adopted: number; changed: number; removed: number }>;
};
