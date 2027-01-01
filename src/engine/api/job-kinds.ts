import { ownerKind } from '../runtime/plugin-host/index.ts';
import {
  stepHandler,
  type JobHandler,
  type JobHandlers,
  type KindName,
  type StepKind,
  type StepKindName,
} from '../runtime/jobs/index.ts';
import type { Kind } from '../runtime/generations/index.ts';
import { derive } from '../data/recompute/index.ts';
import { bulk } from '../data/rows/index.ts';
import { runIndexJob } from '../data/indexes/index.ts';
import { migrate } from '../operations/migrations/index.ts';
import { importer } from '../operations/packages/index.ts';
import { purge, seal, squash } from '../operations/retention/index.ts';
import type { Parts } from './compose/compose.ts';

export type Steps = Record<StepKindName, StepKind>;

export function jobKinds(parts: Parts): { kinds: Record<string, Kind>; steps: Steps } {
  const steps: Steps = { purge: purge(parts.storages), squash, seal, owner: ownerKind(parts.storages) };
  const kinds: Record<string, Kind> = {
    migrate: migrate(parts),
    patchMany: bulk(parts),
    recompute: derive(parts.schemas),
    ...steps,
  };
  Object.assign(kinds, { upgrade: kinds.migrate, removeMany: kinds.patchMany });
  kinds.import = kinds.apply = importer(parts, kinds.migrate);
  return { kinds, steps };
}

// An index is built after the commit that takes its job. A kind this engine does not know goes through a generation
// too, which fails it.
export function jobHandlers(generation: JobHandler, steps: Steps): JobHandlers {
  const byKind: Record<KindName, JobHandler> = {
    migrate: generation,
    upgrade: generation,
    patchMany: generation,
    removeMany: generation,
    import: generation,
    apply: generation,
    revert: generation,
    recompute: generation,
    index: async (c, job, renewal) => () => runIndexJob(c, job, renewal),
    squash: stepHandler(steps.squash),
    purge: stepHandler(steps.purge),
    seal: stepHandler(steps.seal),
    owner: stepHandler(steps.owner),
  };
  return { byKind, unregistered: generation };
}
