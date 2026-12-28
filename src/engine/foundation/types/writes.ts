import type { Query } from './reads.ts';
import type { Expect, PutExpect, Row } from './rows.ts';

export type Pending = { pending?: string[] };

export type Written = { version: string } & Pending;

export type WrittenRows = { items: { table?: string; id: string; version: string }[] } & Pending;

export type DraftWritten = { draft: string } & Pending;

export type Wait = { wait?: boolean };

export type Dry = { dry?: boolean };

export type Operation<R = unknown> = { job?: string; done: boolean; result?: R } & Pending;

export type RowSet = { ids: string[] } | { where?: Query['where'] };

export type Many = { rows: number };

export type Batch = { table: string; put?: (Row & PutExpect)[]; remove?: ({ id: string } & Expect)[] }[];
