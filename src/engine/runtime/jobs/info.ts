import type pg from 'pg';
import type { JobInfo } from '../../foundation/types/types.ts';
import type { JobKind } from './types.ts';
import { UNFINISHED } from './states.ts';
import { tableNames, type JobRow } from './store/views.ts';

// A new job a worker has begun is running.
const PHASES: Record<string, JobInfo['phase']> = {
  new: 'start',
  run: 'scan',
  sweep: 'sweep',
  clean: 'clean',
  step: 'step',
};

export async function jobInfo(db: pg.Pool, kinds: Record<string, JobKind>, j: JobRow): Promise<JobInfo> {
  const done = j.state === 'done';
  const info: JobInfo = {
    job: String(j.id),
    done,
    kind: j.kind,
    dry: j.dry,
    ...publicState(j),
    tables: await tableNames(db, j.branch, j.tables),
    progress: progress(j),
  };
  const result = done ? kinds[j.kind]?.result?.(j) : undefined;
  if (result !== undefined) {
    info.result = result;
  }
  if (j.error) {
    info.error = { subjects: [], ...j.error };
  }
  if (j.retry && UNFINISHED.includes(j.state)) {
    info.retry = j.retry;
  }
  return info;
}

export function publicState(j: Pick<JobRow, 'state' | 'started'>): Pick<JobInfo, 'state' | 'phase'> {
  const phase = j.state !== 'new' || j.started ? PHASES[j.state] : undefined;
  if (phase) {
    return { state: 'running', phase };
  }
  return { state: j.state === 'new' ? 'queued' : (j.state as JobInfo['state']) };
}

// Rows it expects to read are never below what it read; the seconds left go at its rate so far, once it has read some.
export function progress(j: JobRow): JobInfo['progress'] {
  const scanned = Number(j.scanned);
  const total = Math.max(Number(j.total), scanned);
  const passes = j.plan?.passes?.length ?? 0;
  const shown: JobInfo['progress'] = {
    pass: `${Math.min(j.pass + 1, passes)} of ${passes}`,
    scanned,
    applied: Number(j.applied),
    dirty: j.dirty,
    total,
  };
  const running = UNFINISHED.includes(j.state) && scanned > 0 && !!j.elapsed;
  if (running) {
    shown.eta = Math.round((total - scanned) / (scanned / j.elapsed!));
  }
  return shown;
}
