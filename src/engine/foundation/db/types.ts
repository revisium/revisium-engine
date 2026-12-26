import type pg from 'pg';

export type Point = { branch: number; rev: string };

export type Scope = { project: number };

export type Q = pg.Pool | pg.PoolClient;

export type Stored = {
  uid: string;
  id: string;
  data: any;
  note?: any;
  version: string;
  created?: string;
  updated?: string;
};

// `note`: the side values a plugin keyword keeps beside the data (a formula that cannot be computed).
export type Put = { id: string; data: unknown; uid?: string; note?: unknown };
