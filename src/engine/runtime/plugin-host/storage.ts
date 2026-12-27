import type pg from 'pg';
import type { Point, Q } from '../../foundation/db/index.ts';
import type { JobRef } from '../jobs/index.ts';

export type Storage<S = unknown, R extends object = object> = {
  name: string;
  format: number;
  ddl: string;
  upgrades?: Record<number, string>;
  open(q: Q, p?: Point): S;
  jobs?: Record<string, (c: pg.PoolClient, job: JobRef) => Promise<boolean>>;
  admin?(base: Outside): R;
  reset?(): void;
  switched?(q: Q, job: JobRef): Promise<void>;
  cleaned?(q: Q, job: JobRef): Promise<void>;
  purged?(q: Q, gone: { project?: number; branches: number[] }): Promise<void>;
};

export type Own = <S>(s: Storage<S>) => S;

// query: one read snapshot, no request id; call: a write transaction, which a request id replays.
export type Outside = {
  query<T>(fn: (own: Own) => Promise<T>): Promise<T>;
  call<T>(fn: (own: Own) => Promise<T>): Promise<T>;
};
