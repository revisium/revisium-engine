import type { ApplyOptions } from '../../../foundation/types/index.ts';
import type { Stored } from '../../../foundation/db/index.ts';

export type Args = { dir: string; digest: string; exact?: boolean } & Omit<ApplyOptions, 'wait'>;

export type Part = { path: string; kind: string; table?: string; n?: number; lines: number; digest: string };

export type Line = { kind: string; name: string; uid: string; schema: object };

export type Manifest = { format: string; version: number; parts: Part[] };

// A package definition or table and the target's catalog row it matched (`by` uid or name; none: new), under `uid`.
export type Matched = { l: Line; uid: string; to?: Stored; by?: 'uid' | 'name' };

export type Written = { tbl: string; name: string }[];

// `fresh`: loaded and not migrated; `written`: either, once.
export type TableSets = { loaded: Written; migrated: Written; fresh: Written; written: Written };
