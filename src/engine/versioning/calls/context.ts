import { AsyncLocalStorage } from 'node:async_hooks';
import type { Sql } from 'sql-template-tag';
import type { Point, Q } from '../../foundation/db/index.ts';
import type { CallInfo, CallRecorder, Fact } from './facts.ts';

export type UpkeepJob = { kind: 'owner'; key: string; args: { owner: string; step: string } };

// What the composition root hands every call: the statement that follows each touch of a Draft, and the insert of an
// upkeep job of the recorder's storage.
export type Upkeep = {
  onTouch(p: Point): Sql;
  queueJob(q: Q, branch: number, job: UpkeepJob): Promise<unknown>;
};

// The running call: its identity (`key`: the method and its arguments), its claim of a request id, the Drafts its write
// transaction locked, the jobs it queued, the facts noted since the last flush and whether it replayed a stored result.
// A job's step runs in one too.
export type Running = CallInfo & {
  key?: string;
  claimed?: boolean;
  locked: Point[];
  started: string[];
  upkeep: Upkeep;
  rec?: CallRecorder;
  facts?: Fact[];
  replayed?: boolean;
};

export const calls = new AsyncLocalStorage<Running>();

type Make = { [K in Fact['kind']]: (k: Running) => Omit<Extract<Fact, { kind: K }>, 'kind'> };

// A fact of the effect just made, built only when the recorder takes its kind.
export function noted<K extends Fact['kind']>(kind: K, make: Make[K]): void {
  const k = calls.getStore();
  if (k?.rec?.takes(kind)) {
    (k.facts ??= []).push({ kind, ...make(k) } as unknown as Fact);
  }
}

// The side-effect jobs the running call started, all but `own`, its operation's job.
export function pending(own?: string): { pending?: string[] } {
  const ids = [...new Set(calls.getStore()?.started ?? [])].filter((id) => id !== own);
  return ids.length ? { pending: ids } : {};
}
