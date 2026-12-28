import type pg from 'pg';
import type { AfterCommit, Job, JobHandler, Lease } from '../jobs/index.ts';
import type { Generation, Kind, Path } from './types.ts';
import { start } from './start.ts';
import { advance } from './advance.ts';
import { sweep } from './sweep.ts';
import { clean } from './clean.ts';

type StateStep = (g: Generation, c: pg.PoolClient, job: Job, lease: Lease) => Promise<AfterCommit | void>;

const STATES: Record<string, StateStep> = { new: start, run: advance, sweep, clean };

// The steps of a job's generation, by its state.
export function generationHandler(db: pg.Pool, parts: Path, kinds: Record<string, Kind>): JobHandler {
  const g: Generation = { db, parts, kinds };
  return (c, job, lease) => STATES[job.state](g, c, job, lease);
}
