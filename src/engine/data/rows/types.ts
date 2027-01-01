import type { Point, Q } from '../../foundation/db/index.ts';
import type { InDraft } from '../../runtime/draft-states/index.ts';
import type { Work } from '../../runtime/jobs/index.ts';
import type { CtxOf, Plugin } from '../../runtime/plugin-host/index.ts';
import type { Edges } from '../refs/index.ts';
import type { Schemas } from '../tables/index.ts';
import type { WritePath } from './write-path/path.ts';

// The parts of an engine the row writes use.
export type Uses = {
  plugins: Plugin[];
  schemas: Schemas;
  edges: Edges;
  path: WritePath;
  ctxOf: CtxOf;
  inDraft: InDraft;
  inDraftExclusively: InDraft;
  work: Work;
  scanLimit: number;
};

// A table of a point by name, as a job's pass needs it.
export type Tables = { table(q: Q, p: Point, name: string): Promise<{ uid: string }> };

export const LIST = 2_000; // ids in one row call (an id list, a batch)
