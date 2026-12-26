// Storage owned by a plugin or a module: tables of its own in the engine's schema, named
// `<name>_…`, made and upgraded by `init`, its SQL run in the engine's transactions from its own `store/` folder.
import type pg from 'pg';
import type { Point, Q } from '../../foundation/db/store.ts';

export type Storage<S = unknown, R extends object = object> = {
  name: string; // its stamp in table `format`, and the prefix of every table it owns
  format: number; // the format its code reads and writes
  ddl: string; // its tables and indexes at `format`
  upgrades?: Record<number, string>; // n → n + 1: SQL run on a database stamped n
  open(q: Q, p?: Point): S; // its typed store over a client
  jobs?: Record<string, (c: pg.PoolClient, job: JobRef) => Promise<boolean>>; // its upkeep steps (job kind `owner`): true = done
  admin?(base: Outside): R; // its methods on the root handle only
  reset?(): void; // `reset` ran: drop what it remembers
  switched?(q: Q, job: JobRef): Promise<void>; // a job switched, in that transaction
  cleaned?(q: Q, job: JobRef): Promise<void>; // a job cleaned (failed, cancelled, dry), in that transaction
  purged?(q: Q, gone: { project?: number; branches: number[] }): Promise<void>; // in the purge's last step
};
export type JobRef = { id: string; kind: string; args: any }; // a job as its hooks see it
// An owner's store over the transaction of the call: `own(FILES)`.
export type Own = <S>(s: Storage<S>) => S;
// SQL outside any point: `query`, one read snapshot (no request id); `call`, a write transaction (a request id replays it).
export type Outside = {
  query<T>(fn: (own: Own) => Promise<T>): Promise<T>;
  call<T>(fn: (own: Own) => Promise<T>): Promise<T>;
};
