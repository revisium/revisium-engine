import type pg from 'pg';
import type { Sql } from 'sql-template-tag';
import type { Select } from '../../foundation/types/index.ts';
import type { Put, Q } from '../../foundation/db/index.ts';
import type { Ctx, CtxOf, Event, Found, Storage } from '../plugin-host/index.ts';
import type { Job, JobKind, Lease, Pass, Plan } from '../jobs/index.ts';

export type Row = { uid: string; tbl: string; id: string; data: any; note: any; hit: boolean };

// A jsonb transform of `s.data` (`fns`: run first). fresh: rows without a version at G only; changed: a row the
// transform leaves as it is keeps its version, unless G holds one.
type Transform = { joins: string; out: string; bad: string[]; fns?: string[] };
export type Copy = Transform & { count?: string[]; lost?: string; fresh?: boolean; changed?: boolean };

// What a kind adds to a generation. `transform` passes copy Draft rows through `copy`; `derive` passes send the
// generation's rows through `change` and the write path.
export type Kind = JobKind & {
  // At (branch, G): stage target schemas, plan the passes.
  start?(ctx: Ctx, job: Job): Promise<Plan>;
  copy?(job: Job, tbl: string): Copy | undefined;
  // Pending rows, written in this Draft, whose values a copy erased.
  lost?(job: Job, tbl: string, name: string, ids: string[]): void;
  counted?(job: Job, counts: number[]): void;
  transformed?(job: Job): void;
  match?(job: Job): Sql;
  // Derive passes read the matching rows only.
  only?: boolean;
  // Null: the row is removed.
  change?(job: Job, r: Row): Row | null;
  // The hooks see every scanned row, not only the changed ones.
  every?: boolean;
  // The matching rows a replay removes are staged; `drained` gets their removal events once the drain is replayed.
  stagesReplayed?(job: Job): boolean;
  drained?(ctx: Ctx, job: Job, staged: Event[]): Promise<void>;
  // Throws when the saved plan is not one this build makes (before any step of it runs).
  checkPlan?(job: Job): void;
  // Its own passes: the next cursor, null when done.
  steps?: Record<string, (ctx: Ctx, job: Job, pass: Pass) => Promise<string | null>>;
  // What its rows events say besides the rows.
  event?(ctx: Ctx, job: Job, rows: Row[]): Promise<object>;
  // Its writes keep the times a row has at G.
  keep?(job: Job): boolean;
  switched?(q: Q, job: Job): Promise<void>;
  // When it ends failed, not cancelled.
  failed?(q: Q, job: Job): Promise<void>;
  // When its cleanup ends: failed, cancelled or dry.
  cleaned?(q: Q, job: Job): Promise<void>;
  // After the sweep, outside a transaction: plugin DDL.
  declare?(q: Q, job: Job): Promise<void>;
};

// What the composition root hands a generation: contexts at a point, the write path, the owners told of a switch and
// a cleanup, and a revert's drop of the indexes of the tables it removed, on a pool outside a transaction.
export type Path = {
  ctxOf: CtxOf;
  storages: Storage[];
  path: {
    replace(
      ctx: Ctx,
      parts: { name: string; was: Found[]; out: (Put | null)[] }[],
      o: { all?: boolean; staged?: boolean; bad?: Select[]; event?: object },
    ): Promise<{ written: number; staged: Event[] }>;
    write(ctx: Ctx, parts: { name: string; gone: Found[] }[]): Promise<string[]>;
  };
  orphanIndex(q: Q, tables: string[]): Promise<string | null>;
  dropOrphanIndexes(db: pg.Pool, tables: string[], lease?: Lease): Promise<void>;
};

// What every state's step stands on: the worker's pool, the composition root's parts and the kinds.
export type Generation = { db: pg.Pool; parts: Path; kinds: Record<string, Kind> };

// One step of a job's generation: the context at G, the job, its kind and the composition root's parts.
export type Step = { ctx: Ctx; job: Job; kind: Kind; parts: Path };
