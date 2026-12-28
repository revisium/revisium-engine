import type { Ctx, Plugin } from '../../runtime/plugin-host/index.ts';
import type { Tables, WritePath } from '../rows/index.ts';
import { dependants } from './dependants.ts';
import { readEdges } from './edges.ts';
import { propagate } from './recompute.ts';
import type { Changed, Probe } from './types.ts';

// Derived values follow their sources: the rows whose computed fields read changed rows (a plugin's `reads`) are their
// dependants, recomputed in the writing transaction or by a job.
export function derivation(plugins: Plugin[], write: WritePath['write'], lookup: Tables) {
  const d = { plugins, write, lookup };

  return {
    readEdges: (ctx: Ctx) => readEdges(plugins, ctx),
    dependants: (ctx: Ctx, table: string, changed: Changed[], probe?: Probe) =>
      dependants(plugins, ctx, { table, changed }, probe),
    propagate: (ctx: Ctx, table: string, changed: Changed[], names?: boolean) =>
      propagate(d, ctx, { table, changed }, names),
  };
}

export type Derivation = ReturnType<typeof derivation>;
