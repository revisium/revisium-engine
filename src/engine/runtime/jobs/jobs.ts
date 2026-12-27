// A job as the worker (jobs/) and its kinds see it: the persisted job, its plan and passes, what a kind adds, and the
// traits of every kind.
import type pg from 'pg';
import type { Sql } from 'sql-template-tag';
import type { Select } from '../../foundation/types/types.ts';
import type { Ctx, JobRef } from '../plugin-host/plugin.ts';
import type { Q } from '../../foundation/db/index.ts';
import type { Lease } from './store/leases.ts';

export type Row = { uid: string; tbl: string; id: string; data: any; note: any; hit: boolean };
// A jsonb transform of `s.data` (operations/migrations/store/transform/; `fns`: run first); fresh: rows without a version at G only; changed: a row
// the transform leaves as it is keeps its version (unless G holds one).
type Transform = { joins: string; out: string; bad: string[]; fns?: string[] };
export type Copy = Transform & { count?: string[]; lost?: string; fresh?: boolean; changed?: boolean };

export type Pass = { tbl: string; name: string; step: string; [k: string]: any }; // transform, derive, drain, or a step of the kind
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

// The index job (data/indexes), given to the worker by the composition root: it runs after the commit that takes the
// job, on the worker's client outside a transaction, under the attempt's lease, and ends the job itself.
export type IndexJob = (c: pg.PoolClient, job: Job, lease: Lease) => Promise<void>;

// What a kind adds to the mechanism. Passes read the rows of one table in id order: `transform` copies Draft rows
// through `copy`, `derive` sends the generation's rows through the kind's `change` and the write pipeline.
export type Kind = {
  start?(ctx: Ctx, job: Job): Promise<Plan>; // at (branch, G): stage target schemas, plan the passes
  // A kind without a generation (retention.ts): one call per transaction until true (done); a function returned runs after the
  // commit, outside a transaction. It is never failed: an error is retried.
  step?(c: pg.PoolClient, job: Job): Promise<boolean | (() => Promise<void>)>;
  copy?(job: Job, tbl: string): Copy | undefined; // Draft rows of `tbl` into the new shape (migrate)
  lost?(job: Job, tbl: string, name: string, ids: string[]): void; // pending rows (written in this Draft) whose values a copy erased
  counted?(job: Job, counts: number[]): void; // a transform page's counts (`copy.count`)
  transformed?(job: Job): void; // after its last transform pass
  match?(job: Job): Sql; // rows the kind changes
  only?: boolean; // derive passes read matching rows only
  change?(job: Job, r: Row): Row | null; // the change of a matching row; null = remove it
  every?: boolean; // the hooks see every scanned row, not only the changed ones
  steps?: Record<string, (ctx: Ctx, job: Job, pass: Pass) => Promise<string | null>>; // its own passes: the next cursor, null = done
  event?(ctx: Ctx, job: Job, rows: Row[]): Promise<object>; // what its rows events say besides the rows
  keep?(job: Job): boolean; // its writes keep the times a row has at G
  switched?(q: Q, job: Job): Promise<void>; // in the switch transaction
  failed?(q: Q, job: Job): Promise<void>; // when it ends failed (not cancelled), in that transaction
  cleaned?(q: Q, job: Job): Promise<void>; // when its cleanup ends (failed, cancelled or dry), in that transaction
  declare?(q: Q, job: Job): Promise<void>; // after the sweep, outside a transaction: plugin DDL
  result?(job: Job): unknown; // what a done job returns to its caller (an apply's report, a dry migration's preview)
};

// Each kind's traits, the one place they are named; the SQL of store/jobs.ts and the cancel read them.
// lane: `upkeep` jobs (a branch's history) run in order among themselves, beside its Draft jobs; `apart` (an index build)
// neither waits for nor holds back the others. stepped: a step kind (one call per transaction, no generation). guarded:
// an unfinished one refuses Draft changes (maintenance does not). listed: in a branch's job list (a seal: no caller holds its id).
export type Traits = {
  lane: 'draft' | 'upkeep' | 'apart';
  stepped: boolean;
  cancellable: boolean;
  guarded: boolean;
  listed: boolean;
};
const DRAFT: Traits = { lane: 'draft', stepped: false, cancellable: true, guarded: true, listed: true };
export const KINDS: Record<string, Traits> = {
  migrate: DRAFT, // migrate, setSchema, patchSchema, setDefinition
  upgrade: DRAFT,
  patchMany: DRAFT,
  removeMany: DRAFT,
  import: DRAFT,
  apply: DRAFT,
  revert: DRAFT,
  recompute: { ...DRAFT, cancellable: false }, // its cause is written already, it only finishes
  index: { ...DRAFT, lane: 'apart', cancellable: false, guarded: false },
  squash: { lane: 'upkeep', stepped: true, cancellable: false, guarded: false, listed: true },
  purge: { lane: 'draft', stepped: true, cancellable: false, guarded: true, listed: true },
  seal: { lane: 'upkeep', stepped: true, cancellable: false, guarded: false, listed: false },
  owner: { lane: 'upkeep', stepped: true, cancellable: false, guarded: false, listed: false }, // an owner's upkeep step (contract/storage.ts)
};
