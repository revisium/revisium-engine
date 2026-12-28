import type { Select } from './rows.ts';

export const FIRST_N = 10;

export type ErrorCode =
  | 'not_found'
  | 'conflict'
  | 'exists'
  | 'in_use'
  | 'invalid_state'
  | 'too_large'
  | 'invalid_data'
  | 'migration_pending'
  | 'upgrade_required'
  | 'cast_failed'
  | 'dangling_ref'
  | 'scan_refused'
  | 'incomplete_selection'
  | 'merge_conflict'
  | 'upload_pending'
  | 'job_pending'
  | 'stale'
  | 'cancelled'
  | 'unsupported'
  | 'data_loss'
  | 'forbidden'
  | 'no_changes'
  | 'internal';

export class EngineError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public subjects: Select[] = [],
  ) {
    super(message);
    this.subjects = subjects.slice(0, FIRST_N);
  }
}
