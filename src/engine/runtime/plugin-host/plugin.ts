import type { At, Pending, Plugin as ApiPlugin } from '../../foundation/types/index.ts';
import type { Node } from '../../foundation/schema-model/index.ts';
import type { PluginCtx } from './context.ts';
import type { Event, Moved } from './events.ts';
import type { Outside, Storage } from './storage.ts';

export type Shown = { id?: string; data: unknown; version?: string; created?: string; updated?: string };

// A field of `table` computed from rows reached through value edges: forward, hop by hop (rows of `from` whose field
// `path` holds a row of `to`), or backward (rows of `back.table` whose top-level field `back.link` is this row).
// name: it observes ids (a link value itself, or the referrers of a backward read), so a rename recomputes it too.
export type ReadEdge = {
  table: string;
  hops: { from: string; path: string; to: string }[];
  back?: { table: string; link: string };
  name?: boolean;
};

export type Kind = {
  version: number;
  params: { properties: Record<string, object>; required?: string[] };
  typeSlot?: string; // the slot holding the node's type, which an explicit `cast` edits
  node(args: any): object;
};

export type PluginBase = Outside & {
  project: string;
  read<T>(at: At, fn: (ctx: PluginCtx) => Promise<T>): Promise<T>;
  write<T extends object>(
    branch: string,
    fn: (ctx: PluginCtx) => Promise<T>,
    exclusive?: boolean, // no other write of the branch meanwhile: a check of an expected version
  ): Promise<T & Pending>;
};

export type Asset = { key: string; url?: string; [k: string]: unknown };

export interface Plugin<A extends object = object, R extends object = object> extends ApiPlugin {
  kinds?: Record<string, Kind>;
  prepare?(ctx: PluginCtx, e: Event): Promise<void>;
  derived?: boolean;
  edge?: 'value' | 'table' | 'field';
  reads?(ctx: PluginCtx): Promise<ReadEdge[]>;
  before?(ctx: PluginCtx, e: Event): Promise<void>;
  after?(ctx: PluginCtx, e: Event): Promise<void>;
  checkPartial?(ctx: PluginCtx, moved: Moved[], other: PluginCtx): Promise<void>;
  beforeCommit?(ctx: PluginCtx): Promise<void>;
  assets?(nodes: Node[], data: unknown): Asset[];
  project?<R extends Shown>(nodes: Node[], rows: R[]): R[];
  api?(base: PluginBase): A;
  storage?: Storage<unknown, R>;
}

type Each<P> = P extends Plugin<infer A, infer R> ? { api: A; root: R } : never;
type Intersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;

export type ApiOf<P extends readonly Plugin[]> = Intersection<Each<P[number]>['api']>;
export type RootOf<P extends readonly Plugin[]> = Intersection<Each<P[number]>['root']>;
