import type pg from 'pg';
import type { InDraft } from '../../runtime/draft-states/index.ts';
import type { Ctx, Event } from '../../runtime/plugin-host/index.ts';
import type { Schemas } from './schemas/schemas.ts';

// The steps of the write path a catalog change goes through.
export type CatalogPath = {
  prepare<E extends Event>(ctx: Ctx, e: E): Promise<E>;
  around<T>(ctx: Ctx, e: Event, save: () => Promise<T>): Promise<T>;
};

export type Uses = { db: pg.Pool; schemas: Schemas; path: CatalogPath; inDraft: InDraft; inDraftExclusively: InDraft };

export type InBranch = { branch: string; name: string };

export type Document = InBranch & { schema: object };
