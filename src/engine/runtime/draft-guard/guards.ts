// The guard table: per public operation, the Draft states that refuse it. `admit` runs inside the transaction that
// locked the branch row, so no job can start between the check and the change. Nothing else checks Draft state.
import { EngineError } from '../../foundation/types/types.ts';
import { UNFINISHED, firstJobIn, migrationHeld, staleTables, tableNames } from '../jobs/store/jobs.ts';
import { lockDraft } from '../../versioning/versions/store/versions.ts';
import type { Ctx } from '../plugin-host/plugin.ts';
import type { Q, Scope } from '../../foundation/db/store.ts';

// A Draft state that refuses: the refusal, or nothing.
const rules = {
  // an unfinished job (its generation is not the Draft yet, or its rows are being folded or cleaned); an index build, a
  // squash and a seal are none: maintenance, which never meets a Draft change
  job: (q: Q, b: number) => jobIn(q, b, UNFINISHED),
  // a migration or a change of many rows not run yet: its filter and value are encoded against the schema a migration changes
  migrating: (q: Q, b: number) => jobIn(q, b, ['new', 'run'], ['migrate', 'upgrade']),
  bulking: (q: Q, b: number) => jobIn(q, b, ['new', 'run'], ['patchMany', 'removeMany']),
  // a recompute the Draft owes: a recompute job failed for good (an unfinished one is a job)
  stale: async (q: Q, b: number) => {
    const rows = await staleTables(q, b);
    const names = rows.length
      ? await tableNames(
          q,
          b,
          rows.map((r) => r.tbl),
        )
      : [];
    if (rows.length)
      throw new EngineError(
        'stale',
        `tables wait for a recompute: ${names.join(', ')}; write the source again or revert`,
        names.map((table) => ({ table })),
      );
  },
  // a migration queued or running (a job), or the Draft holds one
  migration: async (q: Q, b: number) => {
    const { migrated, job } = await migrationHeld(q, b);
    if (job) throw new EngineError('job_pending', `job ${job} of this branch migrates; wait for it or cancel it`);
    if (migrated)
      throw new EngineError('migration_pending', 'the Draft already holds a migration; commit or revert it first');
  },
};

async function jobIn(q: Q, b: number, states: string[], kinds: string[] | null = null) {
  const j = await firstJobIn(q, b, states, kinds);
  if (j) throw new EngineError('job_pending', `job ${j.id} of this branch is ${j.state}; wait for it or cancel it`);
}

// One row per public operation that changes a branch.
const GUARDS = {
  put: [],
  putMany: [],
  rename: [],
  remove: [],
  createTable: [],
  plugin: [],
  patch: [],
  copy: [],
  batch: [],
  patchMany: ['migrating'],
  removeMany: ['migrating'], // an encoded filter and value never meet a changed schema
  setSchema: ['bulking'],
  patchSchema: ['bulking'],
  'setSchema(dry)': [], // a document save continues the Draft's migration
  'patchSchema(dry)': [],
  migrate: ['migration', 'bulking'],
  'migrate(dry)': ['migration'],
  renameTable: ['job'],
  deleteTable: ['job'],
  createDefinition: ['job'],
  deleteDefinition: ['job'], // catalog changes are not replayed into a job
  commit: ['job', 'stale'],
  publishChangeSet: ['job', 'stale'], // a commit never holds part of a job, nor stale values
  revert: ['job'], // no implicit cancel (cancel first; a recompute finishes)
  'revert(select)': ['job'],
  dropChangeSet: ['job'], // no revert of any kind while a job runs
  merge: ['job'], // the target, and a source Draft (its values may be stale)
  createChangeSet: [],
  addToChangeSet: [],
  removeFromChangeSet: [],
  import: ['job', 'migration', 'stale'], // import and apply (import.ts)
  deleteBranch: ['job'],
  restoreBranch: ['job'], // each branch of the set; a purge is a job of its root
} satisfies Record<string, (keyof typeof rules)[]>;
export type Guarded = keyof typeof GUARDS;

export async function admit(q: Q, branch: number, op: Guarded) {
  await jobIn(q, branch, UNFINISHED, ['import', 'apply']); // ahead of the table: no other write while an import or apply runs (its generation takes none)
  for (const rule of GUARDS[op] as (keyof typeof rules)[]) await rules[rule](q, branch);
}

// The Draft of `branch` locked (exclusively: two such changes queue, none upgrades a shared lock), then admitted by the
// guard table for `op`: the first statements of every Draft change.
export async function admitted(q: Q, s: Scope, branch: string, op: Guarded, exclusive = false) {
  const p = await lockDraft(q, s, branch, exclusive);
  await admit(q, p.branch, op);
  return p;
}
// A Draft change in a transaction of its own, in a context at the locked Draft (api/context.ts).
export type InDraft = <T>(
  s: Scope,
  branch: string,
  op: Guarded,
  fn: (ctx: Ctx) => Promise<T>,
  exclusive?: boolean,
) => Promise<T>;
