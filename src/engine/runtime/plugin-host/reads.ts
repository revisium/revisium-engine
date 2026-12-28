import type { Sql } from 'sql-template-tag';
import type { Backlink, BacklinkCount } from '../../foundation/types/index.ts';

export type Found = { uid: string; tbl: string; id: string; data: any; note?: any; created?: string }; // created: `referring`

// A field of a table that may hold a value.
export type Ref = { table: string; uid: string; path: string };

type Row = { table: string; id: string };

// The referrers of removed rows (`gone`, a statement of their uids), from one snapshot: `rows` to repair, `repaired`
// included; the first `cap + 1` of them (`holders`) and the removed uids they hold; the restrict referrers to name
// (`subjects`); `first`, the first removed row's id, read when they refuse (a subject, or more than `cap` rows).
export type RemovedReferrers = { rows: number; holders: Row[]; held: string[]; subjects: Row[]; first: string | null };

export type Removed = { repairing: Ref[]; restricting: Ref[]; repaired: Row[]; cap: number };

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
  everHeld(tbl: string, ids: string[]): Promise<{ id: string; data: any }[]>;
  writtenMatching(tbl: string, jsonpaths: string[]): Promise<string[]>;
};
