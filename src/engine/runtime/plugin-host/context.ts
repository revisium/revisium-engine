import type { Backlink, BacklinkCount, LinkFrom, Path } from '../../foundation/types/index.ts';
import type { Node } from '../../foundation/schema-model/index.ts';
import type { Point, Put, Q } from '../../foundation/db/index.ts';
import type { Enqueue, JobRef } from '../jobs/index.ts';
import type { Reads } from './reads.ts';
import type { Own } from './storage.ts';

// schema: refs resolved; raw: as stored; version: changes with the schema or a definition it uses.
export type Table = { name: string; uid: string; schema: object; raw: object; nodes: Node[]; version: string };

export type PluginCtx = {
  p: Point;
  store: Reads;
  tables(): Promise<Table[]>;
  versions(table: string, uids: string[]): Promise<string[]>;
  write(table: string, rows: Put[], by?: string): Promise<void>;
  setSchema(name: string, edit: (raw: object) => object): Promise<void>;
  job?: JobRef;
  enqueue(job: Enqueue): Promise<string>;
  lock(keys: string[] | null, exclusive?: boolean): Promise<void>;
  own: Own;
  refs: {
    referrers(table: string, id: string, after?: Backlink, limit?: number): Promise<Backlink[]>; // by (table, id, path)
    counts(table: string, id: string, upTo?: number): Promise<BacklinkCount[]>; // per field, up to upTo + 1
    references(table: string, field?: Path, after?: Backlink, limit?: number): Promise<Backlink[]>;
    linksFrom(table: string, id: string): Promise<LinkFrom[]>;
    dependants(
      table: string,
      changed: { uid: string; id: string; data: any }[],
    ): Promise<Map<string, Set<string> | null>>;
    edges(): Promise<{ table: string; path: string; target: string | null }[]>; // target null: a pair, no hop
  };
};

// q: the call's transaction, or the pool for a read.
export type Ctx = PluginCtx & { q: Q };

export type CtxOf = (q: Q, p: Point, job?: JobRef) => Ctx;
