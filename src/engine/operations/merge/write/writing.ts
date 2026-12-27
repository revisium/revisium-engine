import type pg from 'pg';
import type { At, MergeOptions } from '../../../foundation/types/types.ts';
import type { Scope } from '../../../foundation/db/index.ts';
import type { InDraft } from '../../../runtime/draft-guard/index.ts';
import type { Ctx, Event, Plugin } from '../../../runtime/plugin-host/index.ts';
import type { Schemas } from '../../../data/tables/catalog.ts';
import type { Edges } from '../../../data/refs/edges.ts';
import type { WritePath } from '../../../data/rows/write.ts';

export type Uses = {
  db: pg.Pool;
  plugins: Plugin[];
  schemas: Schemas;
  edges: Edges;
  path: WritePath;
  inDraft: InDraft;
};

// A merge of `from` into the Draft of `branch`.
export type Request = { s: Scope; branch: string; from: At; opts: MergeOptions };

export type Table = Awaited<ReturnType<Schemas['tables']>>[number];

// The plan written as ordinary Draft writes: the events so far, verified at the end.
export type Writing = { engine: Uses; ctx: Ctx; req: Request; events: Event[] };

export async function persistStep(w: Writing, e: Event, write: () => Promise<unknown>): Promise<void> {
  await w.engine.path.persist(w.ctx, e, write);
  w.events.push(e);
}

export const fromDraft = (from: At): from is { branch: string; at: 'draft' } => 'at' in from && from.at === 'draft';
