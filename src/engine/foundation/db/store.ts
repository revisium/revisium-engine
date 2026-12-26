// What every layer passes to and gets from the store: a point, the client, a stored row, a row to write.
import type pg from 'pg';

export type Point = { branch: number; rev: string }; // a readable state: branch lineage + revision
export type Scope = { project: number }; // the project every name and revision id is resolved in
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
export type Put = { id: string; data: unknown; uid?: string; note?: unknown }; // note: plugin side values (a job's recompute)
