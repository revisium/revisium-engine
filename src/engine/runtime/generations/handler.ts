import type pg from 'pg';
import type { AfterCommit, Job, JobHandler, Renewal } from '../jobs/index.ts';
import type { Generation, Kind, Path } from './types.ts';
import { start } from './start.ts';
import { advance } from './advance.ts';
import { sweep } from './sweep.ts';
import { clean } from './clean.ts';

type StateStep = (g: Generation, c: pg.PoolClient, job: Job, renewal: Renewal) => Promise<AfterCommit | void>;

const STATES: Record<string, StateStep> = { new: start, run: advance, sweep, clean };

// The steps of a job's generation, by its state.
export function generationHandler(parts: Path, kinds: Record<string, Kind>): JobHandler {
  const g: Generation = { parts, kinds };
  return (c, job, renewal) => STATES[job.state](g, c, job, renewal);
}
