import type pg from 'pg';
import type { Hook } from '../../foundation/types/index.ts';
import type { Work } from '../../runtime/jobs/index.ts';
import { queueOwnerStep, refuseSharedNames, type Plugin, type Recorder } from '../../runtime/plugin-host/index.ts';
import { writeTransaction, type Upkeep } from '../../versioning/call-context/index.ts';
import { leaveSets } from '../../operations/partial/index.ts';
import { afterCommit } from '../../operations/retention/index.ts';
import { Schemas } from '../../data/tables/index.ts';
import { dropOrphanIndexes, orphanIndex } from '../../data/indexes/index.ts';
import { writePath } from '../../data/rows/index.ts';
import { Edges, integrity } from '../../data/refs/index.ts';
import { derivation } from '../../data/recompute/index.ts';
import { contextOf } from './point-context.ts';
import { drafts } from './draft-context.ts';
import { builtInsCurrent, indexesHook } from './engine-hooks.ts';
import { outside } from './owner-sql.ts';

// The hooks the write path calls, in this order: the built-ins check, references, declared indexes, then the plugins in
// theirs.
export function compose(db: pg.Pool, plugins: Plugin[], rec?: Recorder) {
  const storages = storagesOf(plugins, rec);
  refuseSharedNames(storages);
  const schemas = new Schemas(plugins);
  const edges = new Edges(plugins);
  const hooks: Plugin[] = [];
  const path = writePath(hooks, (q, p, name) => schemas.table(q, p, name));
  const derived = derivation(plugins, path.write, schemas);
  hooks.push(builtInsCurrent(schemas), integrity(edges, path.write, derived), indexesHook(edges), ...plugins);
  const ctxOf = contextOf({ plugins, schemas, edges, path, derived });
  const upkeep: Upkeep = { afterTouch: leaveSets, queueOwnerStep };
  return {
    db,
    plugins,
    storages,
    outside: outside(db),
    hooks,
    schemas,
    edges,
    path,
    ctxOf,
    ...drafts(db, ctxOf),
    writeTransaction: <T>(fn: (c: pg.PoolClient) => Promise<T>) => writeTransaction(db, fn),
    rec,
    upkeep,
    afterCommit,
    orphanIndex,
    dropOrphanIndexes,
  };
}

export type Parts = ReturnType<typeof compose>;

export type Core = Parts & { work: Work; scanLimit: number; lease: number; admit?: Hook };

// The recorder's storage (an audit module's) is owned like a plugin's.
function storagesOf(plugins: Plugin[], rec?: Recorder) {
  const storages = plugins.flatMap((p) => p.storage ?? []);
  if (rec) {
    storages.push(rec.storage);
  }
  return storages;
}
