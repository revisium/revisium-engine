import type pg from 'pg';
import type { Sql } from 'sql-template-tag';
import type { Point, Scope } from '../../foundation/db/index.ts';
import type { InDraft } from '../../runtime/draft-states/index.ts';
import type { Work } from '../../runtime/jobs/index.ts';
import type { CtxOf, Plugin } from '../../runtime/plugin-host/index.ts';
import type { Schemas } from '../../data/tables/index.ts';
import type { Edges } from '../../data/refs/index.ts';
import type { WritePath } from '../../data/rows/index.ts';

// The parts a Draft operation uses; `afterCommit`: what a commit's statement also queues; `lease`: the `lease` option.
export type Uses = {
  db: pg.Pool;
  plugins: Plugin[];
  hooks: Plugin[];
  schemas: Schemas;
  edges: Edges;
  path: WritePath;
  ctxOf: CtxOf;
  inDraftExclusively: InDraft;
  work: Work;
  lease: number;
  afterCommit: (branch: number) => Sql;
};

// The Draft `p` of branch `branch` of project `s`, locked and admitted by the caller.
export type Locked = { s: Scope; branch: string; p: Point };

// The project a handle's Draft operations act in, with the parts they use.
export type Handle = { engine: Uses; s: Scope };
