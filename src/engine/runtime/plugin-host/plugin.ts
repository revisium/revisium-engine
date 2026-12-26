// The plugin contract. A plugin owns one schema keyword. The base finds the keyword in table
// schemas and calls the plugin around every Draft change, inside the write transaction.
import type {
  At,
  Backlink,
  BacklinkCount,
  LinkFrom,
  Op,
  Path,
  Pending,
  Plugin as ApiPlugin,
} from '../../foundation/types/types.ts';
import type { Node } from '../../foundation/schema-model/tree.ts';
import type { Point, Put, Q } from '../../foundation/db/store.ts';
import type { JobRef, Outside, Own, Storage } from './storage.ts';
import type { CallInfo, Fact, Queue } from '../../versioning/calls/facts.ts';

export type { JobRef };

// schema: refs resolved; raw: as stored; nodes: its tree (refs followed); version: changes with it or a definition.
export type Table = { name: string; uid: string; schema: object; raw: object; nodes: Node[]; version: string };

// One Draft change. `to` null = removed. `ops` = the migration ops of this table (absent on create).
export type Event =
  | {
      kind: 'rows';
      table: string;
      schema: object;
      nodes: Node[];
      rows: { id: string; data: unknown }[]; // put, putMany, ctx.write, a recompute, a job
      by?: string; // the keyword of the plugin whose own write this is (its fields as given)
      restore?: boolean;
      before?: { uid: string; id: string; data: unknown }[];
    } // a package's rows (import.ts); the rows as before the change, when ctx.p is not
  | { kind: 'row'; table: string; id: string; to: string | null; before?: { uid: string; id: string; data: unknown }[] } // rename, remove; before: all rows removed with it
  | { kind: 'table'; table: string; to: string | null } // renameTable, deleteTable
  | { kind: 'schema'; table: string; schema: object; nodes: Node[]; ops?: Op[]; was?: Node[] }; // createTable, migrate, merge (was: the tree before)

// A table (tbl = CATALOG, id/was = its names) or row whose state at ctx.p differs from before a partial
// commit (ctx.p = the new revision) or partial revert (ctx.p = the Draft). id/was null = absent; data: a row's data at
// Head and in the Draft before the change (null = absent), so what it linked before is seen too.
export type Moved = {
  table: string;
  tbl: string;
  uid: string;
  id: string | null;
  was: string | null;
  data?: unknown[];
};

// Typed reads at a point (store/reads.ts): the only way a plugin reads rows. A field path is the plugin form ('a.b',
// 'a[]', 'a[].b'). Each method is described where it is implemented.
export type Found = { uid: string; tbl: string; id: string; data: any; note?: any; created?: string }; // created: `referring`
export type Ref = { table: string; uid: string; path: string }; // a field of a table that may hold a value
export type Reads = {
  byId(tbl: string, ids: string[]): Promise<Found[]>;
  byUid(uids: string[]): Promise<Found[]>;
  byValue(tbl: string, paths: string[], values: string[], cap?: number): Promise<Found[]>;
  referring(tbl: string, path: string, values: string[], limit: number): Promise<Found[]>;
  absent(tbl: string | undefined, uids: string[]): Promise<string[]>;
  lastNames(uids: string[]): Promise<{ uid: string; id: string }[]>;
  names(uids: string[]): Promise<{ uid: string; id: string }[]>;
  counts(refs: Ref[], id: string, cap?: number): Promise<BacklinkCount[]>;
  referrers(refs: Ref[], id: string, after?: Backlink, limit?: number): Promise<Backlink[]>;
  everHeld(tbl: string, ids: string[]): Promise<{ id: string; data: any }[]>;
  writtenMatching(tbl: string, jsonpaths: string[]): Promise<string[]>;
};

// What a hook may use: the point it works at (the locked Draft for writes), the tables visible there, typed reads and
// writes into that Draft. SQL only through `own`, over the plugin's own tables.
export type PluginCtx = {
  p: Point;
  store: Reads; // typed reads at p: the only way a plugin reads rows
  tables(): Promise<Table[]>;
  versions(table: string, uids: string[]): Promise<string[]>; // the versions these rows of `table` show (what a row write returns)
  write(table: string, rows: Put[], by?: string): Promise<void>; // rows of `table` through the write path (prepare, validate, hooks);
  // `by`: a plugin's own write (the event says so)
  setSchema(name: string, edit: (raw: object) => object): Promise<void>; // a table or `project:` schema, edited: a new catalog version, no data migration
  job?: JobRef; // the base's: inside a job ctx.p is its generation (jobs.ts)
  enqueue(job: Enqueue): Promise<string>; // a job, in this transaction; returns its id
  lock(keys: string[] | null, exclusive?: boolean): Promise<void>; // advisory locks on keys for this transaction (none in a job); null: the whole Draft
  own: Own; // an owner's store in this transaction (contract/storage.ts)
  refs: {
    // references at p (features/refs)
    referrers(table: string, id: string, after?: Backlink, limit?: number): Promise<Backlink[]>; // ordered by (table, id, path)
    counts(table: string, id: string, upTo?: number): Promise<BacklinkCount[]>; // referring rows per field, up to upTo + 1
    references(table: string, field?: Path, after?: Backlink, limit?: number): Promise<Backlink[]>; // rows holding the table (x-table) or its field (x-field)
    linksFrom(table: string, id: string): Promise<LinkFrom[]>; // references a row holds, by concrete path
    dependants(
      table: string,
      changed: { uid: string; id: string; data: any }[],
    ): Promise<Map<string, Set<string> | null>>; // row uids, through read edges
    edges(): Promise<{ table: string; path: string; target: string | null }[]>; // value edges of the tables at p (a field holding a row of `target`; null: a pair, no hop)
  };
};
// The base's own context: a hook's, plus the transaction (or the pool for reads) the base runs its SQL in.
export type Ctx = PluginCtx & { q: Q };
export type Shown = { id?: string; data: unknown; version?: string; created?: string; updated?: string }; // a stored row a reader gets
export type CtxOf = (q: Q, p: Point, job?: JobRef) => Ctx; // a context at point p; inside a job, p is its generation (api/context.ts)
// A field of table `table` computed from rows reached through value edges: forward, hop by hop (rows of `from` whose
// field `path` holds a row of `to`), or backward (rows of `back.table` whose top-level field `back.link` is this row).
// `name`: it observes ids (a link value itself, or the referrers of a backward read): a rename recomputes it too.
export type ReadEdge = {
  table: string;
  hops: { from: string; path: string; to: string }[];
  back?: { table: string; link: string };
  name?: boolean;
};
export type Enqueue = { kind: string; key?: string; tables?: string[]; args?: object; dry?: boolean };

// A kind: a built-in whose body is the plugin's code. A use `{ "$ref": <its ref>, "x-with": args }` stands
// for `node(args)`: the arguments checked against `params` (an object schema; `"x-slot": true` marks a schema argument),
// their defaults applied. `typeSlot`: the slot holding the node's type (an explicit `cast` edits it). `version` changes
// only when stored data changes shape (an engine storage format step).
export type Kind = {
  version: number;
  params: { properties: Record<string, object>; required?: string[] };
  typeSlot?: string;
  node(args: any): object;
};

/**
 * A plugin, as `create` takes it: the shipped ones (`links`, `tableRefs`, `fieldRefs`, `formulas`, `files`, `system`).
 * Opaque in the package's public API: its members are not part of the public contract in 1.0 (the internal contract:
 * docs/architecture/plugins.md). `A`: the public methods its `api` adds to every handle of an engine created with it
 * (`ApiOf`); `R`: the ones its storage adds to the root only (`RootOf`).
 */
export interface Plugin<A extends object = object, R extends object = object> extends ApiPlugin {
  kinds?: Record<string, Kind>; // the kinds it ships ('builtin:Link' → …), resolved from code, never catalog rows
  // Before validation: may replace `e.rows` (rows: put, putMany, rows rewritten by a migration, a merged
  // row of a partial commit/revert; keep each row's other properties) or `e.schema` (schema). Throw = refuse.
  prepare?(ctx: PluginCtx, e: Event): Promise<void>;
  derived?: boolean; // values of keyword fields are computed in prepare: a merge does not compare them
  edge?: 'value' | 'table' | 'field'; // a keyword field references a row of the table the keyword names, a table, a field (features/refs)
  reads?(ctx: PluginCtx): Promise<ReadEdge[]>; // its fields computed from other rows (features/derive recomputes them on a change)
  before?(ctx: PluginCtx, e: Event): Promise<void>; // before the write: take locks
  after?(ctx: PluginCtx, e: Event): Promise<void>; // after the write, fresh snapshot: verify (throw = roll back) or follow up
  checkPartial?(ctx: PluginCtx, moved: Moved[], other: PluginCtx): Promise<void>; // after a partial commit/revert (other = the Draft / the Head): throw incomplete_selection
  beforeCommit?(ctx: PluginCtx): Promise<void>; // ctx.p = the revision being committed: its versions have seq = ctx.p.rev. Throw = refuse
  assets?(nodes: Node[], data: unknown): { key: string; url?: string; [k: string]: unknown }[]; // resources outside the engine a row holds (a file: export lists it)
  project?<R extends Shown>(nodes: Node[], rows: R[]): R[]; // rows as read (get, list, query, expect), from the row's own columns
  api?(
    base: Outside & {
      project: string; // the handle's project, by name
      read<T>(at: At, fn: (ctx: PluginCtx) => Promise<T>): Promise<T>;
      // a Draft change (its `pending` added); exclusive: no other write of the branch meanwhile (a check of an expected version)
      write<T extends object>(
        branch: string,
        fn: (ctx: PluginCtx) => Promise<T>,
        exclusive?: boolean,
      ): Promise<T & Pending>;
    },
  ): A; // extra public methods
  storage?: Storage<unknown, R>; // tables of its own (contract/storage.ts)
}
// The public methods a list of plugins adds: to every handle (`api`), to the root only (`admin` of its storage). Each is
// the intersection of the plugins' own (unknown: none).
type Each<P> = P extends Plugin<infer A, infer R> ? { api: A; root: R } : never;
type All<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;
export type ApiOf<P extends readonly Plugin[]> = All<Each<P[number]>['api']>;
export type RootOf<P extends readonly Plugin[]> = All<Each<P[number]>['root']>;

/**
 * What the `audit` option of `create` takes: the audit module, `audit({ level })`. Opaque in the package's public API:
 * its members are not part of the public contract in 1.0 (the internal contract: docs/architecture/plugins.md). `A`, `R`:
 * the `audit` member it gives a project handle and the root (`AuditOf`).
 */
export interface Recorder<A extends object = object, R extends object = object> {
  // its tables, stamp, upkeep steps and `reset` (contract/storage.ts)
  storage: Storage;
  // whether it takes facts of this kind (by its level now)
  takes(kind: Fact['kind']): boolean;
  // in the transaction, before its commit
  record(q: Q, call: CallInfo, facts: Fact[], queue: Queue): Promise<void>;
  // the `audit` member of a project handle, and of the root (`engine`); `base` as a plugin's `api` gets it
  api(base: Parameters<NonNullable<Plugin['api']>>[0]): { project: A; engine: R };
}
// The `audit` member a recorder (`create` option `audit`) gives a project handle or the root (unknown: no recorder).
export type AuditOf<Rec, K extends 'project' | 'engine'> = Rec extends Recorder
  ? { audit: ReturnType<Rec['api']>[K] }
  : unknown;
