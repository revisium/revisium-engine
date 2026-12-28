import type { Sql } from 'sql-template-tag';
import type { Backlink, BacklinkCount } from '../../foundation/types/index.ts';

export type Found = { uid: string; tbl: string; id: string; data: any; note?: any; created?: string }; // created: `referring`

// A field of a table that may hold a value.
export type Ref = { table: string; uid: string; path: string };

type Row = { table: string; id: string };

// A row to repair, and its uid.
export type Holder = Row & { uid: string };

// The referrers of removed rows (`gone`, a statement of their uids), from one snapshot: `rows` to repair, the rows
// `repaired` before (uids) included; the restrict referrers to name (`subjects`). When they refuse (a subject, or more
// than `cap` rows), `first`, the first removed row's id; else the rows to repair (`holders`), in the order a removal in
// the call writes them.
export type RemovedReferrers = { rows: number; subjects: Row[]; first: string | null; holders: Holder[] };

export type Removed = { repairing: Ref[]; restricting: Ref[]; repaired: string[]; cap: number };

// A field path is in the plugin form: 'a.b', 'a[]', 'a[].b'.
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
  removedReferrers(gone: Sql, of: Removed): Promise<RemovedReferrers>;
  // Of `uids`, those of removed rows (`gone`).
  removedAmong(gone: Sql, uids: string[]): Promise<string[]>;
  everHeld(tbl: string, ids: string[]): Promise<{ id: string; data: any }[]>;
  writtenMatching(tbl: string, jsonpaths: string[]): Promise<string[]>;
};
