export type At = { branch: string; at: 'draft' | 'head' } | { rev: string };

export type Path = string[];

export type Select = { table: string; id?: string; path?: Path };

export type Row = { id: string; data: unknown; version?: string; note?: object };

export type RowTimes = { createdAt: string; updatedAt: string };

export type ReadRow = Row & { version: string } & RowTimes;

export type Paging<A = string> = { after?: A; limit?: number };

export type Page<T> = { items: T[]; next?: string };

export type Expect = { expect?: string };

export type PutExpect = { expect?: string | null };

export type HostOption = { host?: boolean };
