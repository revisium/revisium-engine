import type pg from 'pg';
import type { Select } from '../../foundation/types/index.ts';
import type { Renewal } from './renewal.ts';
import type { KindName } from './kinds.ts';

// A job as its hooks see it.
export type JobRef = { id: string; kind: string; args: any };

export type Enqueue = { kind: string; key?: string; tables?: string[]; args?: object; dry?: boolean };

// `step`: transform, derive, drain, or a step of the kind.
export type Pass = { tbl: string; name: string; step: string; [k: string]: any };

export type Plan = { passes: Pass[]; drains?: number; failing?: Select[]; [k: string]: any };

export type Job = JobRef & {
  branch: number;
  key: string | null;
  dry: boolean;
  state: string;
  base: string;
  seq: string | null;
  tables: string[];
  plan: Plan;
  pass: number;
  cursor: string | null;
  scanned: number;
  applied: number;
  total: number;
  tries: number;
  error: any;
};

export type AfterCommit = () => Promise<void>;

// One step of a job in the worker's transaction, under the attempt's lease and its renewer; the work it returns runs
// after the commit.
export type JobHandler = (c: pg.PoolClient, job: Job, renewal: Renewal) => Promise<AfterCommit | void>;

// What every kind may add: a step kind's step (true once done), and what a done job returns to its caller.
export type JobKind = {
  step?(c: pg.PoolClient, job: Job, renewal: Renewal): Promise<boolean | AfterCommit>;
  result?(job: Job): unknown;
};

// The handler of each kind; `unregistered` takes a job of a kind this engine does not know.
export type JobHandlers = { byKind: Record<KindName, JobHandler>; unregistered: JobHandler };

export type StepKind = JobKind & { step(c: pg.PoolClient, job: Job, renewal: Renewal): Promise<boolean | AfterCommit> };
