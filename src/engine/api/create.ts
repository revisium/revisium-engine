// The engine: one pool, its parts (api/context.ts) and one worker for all projects, the job kinds registered. The root
// handle is also the handle of project `default`; `admit`: the host's hook, asked before every call of every handle.
// Options of the worker: `workerUrl`, a connection string of its own (else it shares the pool);
// `lease`, how long a job stays with a worker that stopped renewing it (its process died), in ms.
import type { Engine, Hook } from '../foundation/types/types.ts';
import {
  firstUse,
  ownerKind,
  upgradeOwners,
  type ApiOf,
  type Plugin,
  type RootOf,
  type AuditOf,
  type Recorder,
} from '../runtime/plugin-host/index.ts';
import {
  Worker,
  control,
  jobTables,
  stepHandler,
  type JobHandler,
  type JobHandlers,
  type KindName,
  type StepKind,
  type StepKindName,
} from '../runtime/jobs/index.ts';
import { generationHandler, generationTables, type Kind } from '../runtime/generations/index.ts';
import { derive } from '../data/derive/dependants.ts';
import { migrate } from '../operations/migrations/index.ts';
import { importer } from '../operations/packages/index.ts';
import { bulk } from '../data/rows/kinds.ts';
import { purge, retentionTables, squash, seal } from '../operations/retention/index.ts';
import { ENGINE, FORMAT, createSchema, dropSchema, pool, setupLock, stamps } from '../foundation/db/index.ts';
import { callTables, writeTransaction } from '../versioning/calls/index.ts';
import { branchTables } from '../versioning/branches/index.ts';
import { versionTables } from '../versioning/versions/index.ts';
import { partialTables } from '../operations/partial/index.ts';
import { compose } from './context.ts';
import { runIndexJob } from '../data/indexes/index.ts';
import { admin, newProject } from './admin.ts';
import { DEFAULT, scoped } from './project.ts';

const SCAN_LIMIT = 10_000; // a table is big above SCAN_LIMIT versions
const LEASE = 10_000;

// The DDL of each module that owns tables, a table after the tables it references.
const TABLES = [branchTables, versionTables, callTables, jobTables, generationTables, partialTables, retentionTables];

// The handles carry the public methods of the plugins given (a list written in the call, or one kept `as const`) and the
// `audit` member of the recorder given; the root also the plugins' root methods.
type Typed<P extends readonly Plugin[], Rec> = Engine<
  ApiOf<P> & AuditOf<Rec, 'project'>,
  RootOf<P> & AuditOf<Rec, 'engine'>
>;
export default function create<const P extends readonly Plugin[] = [], Rec extends Recorder | undefined = undefined>(
  databaseUrl: string,
  plugins?: P,
  o: { worker?: boolean; scanLimit?: number; admit?: Hook; workerUrl?: string; lease?: number; audit?: Rec } = {},
): Typed<P, Rec> {
  const db = pool(databaseUrl);
  const jobs = o.workerUrl ? pool(o.workerUrl) : db;
  const parts = compose(db, [...(plugins ?? [])], o.audit);
  const steps: Record<StepKindName, StepKind> = {
    purge: purge(parts.storages),
    squash,
    seal,
    owner: ownerKind(parts.storages),
  };
  const kinds: Record<string, Kind> = {
    migrate: migrate(parts),
    patchMany: bulk(parts),
    recompute: derive(parts.schemas),
    ...steps,
  };
  Object.assign(kinds, { upgrade: kinds.migrate, removeMany: kinds.patchMany });
  kinds.import = kinds.apply = importer(parts, kinds.migrate);
  const checked = firstUse(db, parts.storages);
  const worker = new Worker(
    jobs,
    jobHandlers(generationHandler(jobs, parts, kinds), steps),
    { upkeep: parts.upkeep, rec: o.audit },
    { on: o.worker ?? true, lease: o.lease ?? LEASE, ready: checked.ready },
  );
  const work = control(db, worker, (fn) => writeTransaction(db, fn), kinds);
  // Every call: the stamps checked (once), then the host's hook.
  const admit: Hook = async (call) => {
    await checked.ready();
    return o.admit?.(call) ?? true;
  };
  const core = { ...parts, work, scanLimit: o.scanLimit ?? SCAN_LIMIT, admit };
  return Object.assign(scoped(core, DEFAULT, 'default', admin(core)), {
    // The engine's tables made if missing, with project `default`, then each owner's; tables there in this engine's
    // format are kept as they are; any other state is refused. Safe beside other engines on the database.
    async init() {
      await writeTransaction(db, async (c) => {
        await setupLock(c);
        const found = await stamps(c);
        if (!found) {
          await createSchema(c, TABLES);
          await newProject(parts.schemas, c, 'default');
        }
        await upgradeOwners(c, parts.storages, found ?? new Map([[ENGINE, FORMAT]]));
      });
      checked.void(); // after the commit: the next use reads the stamps it wrote
    },

    // Tests only: every table dropped and made again. Every handle taken before is void: project ids start again. Held
    // against this engine's own worker (a step's locks and the drop's deadlock); calls in flight and other engines on the
    // database are the host's concern.
    async reset() {
      await worker.hold(async () => {
        await dropSchema(db);
        for (const s of parts.storages) s.reset?.();
        await this.init();
      });
    },

    async close() {
      await worker.stop();
      await db.end();
      if (jobs !== db) await jobs.end();
    },
  }) as Typed<P, Rec>;
}

// The handler of each kind: an index build after the commit that takes its job, a step kind's step, or the next step
// of the job's generation; a kind this engine does not know goes through a generation too, which fails it.
function jobHandlers(generation: JobHandler, steps: Record<StepKindName, StepKind>): JobHandlers {
  const byKind: Record<KindName, JobHandler> = {
    migrate: generation,
    upgrade: generation,
    patchMany: generation,
    removeMany: generation,
    import: generation,
    apply: generation,
    revert: generation,
    recompute: generation,
    index: async (c, job, lease) => () => runIndexJob(c, job, lease),
    squash: stepHandler(steps.squash),
    purge: stepHandler(steps.purge),
    seal: stepHandler(steps.seal),
    owner: stepHandler(steps.owner),
  };
  return { byKind, unregistered: generation };
}
