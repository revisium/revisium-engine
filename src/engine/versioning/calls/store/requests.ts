// The request ledger: the context of the running call (set by requests.ts `guard`), the request-id claim (a request
// id's claim and stored result) and the Draft version check (a Draft's version and touches).
import { AsyncLocalStorage } from 'node:async_hooks';
import sql from 'sql-template-tag';
import { EngineError } from '../../../foundation/types/types.ts';
import { leave } from '../../../operations/partial/store/changesets.ts';
import type { Point, Q } from '../../../foundation/db/store.ts';
import type { CallInfo, Fact } from '../facts.ts';
import type { Recorder } from '../../../runtime/plugin-host/plugin.ts';

// The context of the running call: the handle's project, the call's identity (method + its arguments), its claim, the
// Drafts its write transaction locked, the jobs it put on the queue (jobs/control.ts `enqueue`). A job's step runs in one
// too (jobs/worker.ts).
export type Running = CallInfo & { key?: string; claimed?: boolean; locked: Point[]; started: string[] } & Recording;
// The engine's recorder (contract/facts.ts), the facts noted since the last flush, whether the call replayed a stored result.
type Recording = { rec?: Recorder; facts?: Fact[]; replayed?: boolean };
export const calls = new AsyncLocalStorage<Running>();

// A fact of the effect just made, built only when the recorder takes its kind.
type Make = { [K in Fact['kind']]: (k: Running) => Omit<Extract<Fact, { kind: K }>, 'kind'> };
export function noted<K extends Fact['kind']>(kind: K, make: Make[K]) {
  const k = calls.getStore();
  if (k?.rec?.takes(kind)) (k.facts ??= []).push({ kind, ...make(k) } as unknown as Fact);
}
// The side-effect jobs the running call started (all but `own`, its operation's job): a write's `pending`.
export function pending(own?: string): { pending?: string[] } {
  const ids = [...new Set(calls.getStore()?.started ?? [])].filter((id) => id !== own);
  return ids.length ? { pending: ids } : {};
}

// The request-id claim, in store/tx.ts `transaction` (every write transaction): the first write transaction of a call with a request id is its deciding
// one. It claims (project, id), waiting on an attempt still running, and runs the body; or, the id stored, skips the
// body and returns the stored result (another call's id: conflict). Effect and result commit together; a refused
// attempt stores nothing. A second write transaction of such a call is refused: a retry would replay only the first.
export async function claim<T>(c: Q, body: () => Promise<T>): Promise<T> {
  const k = calls.getStore();
  if (!k?.request) return body();
  if (k.claimed)
    throw new EngineError('unsupported', `${k.key}: a second write transaction under request ${k.request}`);
  k.claimed = true;
  if (
    !(
      await c.query(
        sql`insert into request (project, id, op) values (${k.project}, ${k.request}, ${k.key}) on conflict do nothing`,
      )
    ).rowCount
  ) {
    const {
      rows: [r],
    } = await c.query(sql`select op, result from request where project = ${k.project} and id = ${k.request}`); // a fresh statement: the winner's row
    if (r.op !== k.key) throw new EngineError('conflict', `request ${k.request} was used for another call`);
    k.replayed = true;
    return (r.result ?? undefined) as T;
  }
  const out = await body();
  await c.query(
    sql`update request set result = ${JSON.stringify(out ?? null)} where project = ${k.project} and id = ${k.request}`,
  );
  return out;
}

// The Draft version check, in lockDraft (every Draft change passes it). A Draft's version: its number and how many committed transactions
// touched it (each that locked it adds a row, `touched`: concurrent writers never queue on it; the sum of `k`). A writer
// in flight is not counted; once it commits, the count is higher, so a version read meanwhile is stale. `expectDraft`
// is compared once, at the first Draft the call locks, under the exclusive lock (`checking`): no writer is in flight.
const touches = async (q: Q, p: Point): Promise<number> =>
  Number(
    (await q.query(sql`select coalesce(sum(k), 0) as n from touch where branch = ${p.branch} and draft = ${p.rev}`))
      .rows[0].n,
  );
export const draftVersion = async (q: Q, p: Point) => `${p.rev}.${await touches(q, p)}`;
// A Draft write's result: the version once its transaction commits (its own touch counted; a writer committing meanwhile
// makes it stale, so `expectDraft` with it is refused, never wrongly admitted).
export const drafted = async (q: Q, p: Point) => ({ draft: `${p.rev}.${(await touches(q, p)) + 1}`, ...pending() });
export const checking = () => calls.getStore()?.expectDraft !== undefined;
export async function locked(q: Q, p: Point) {
  const k = calls.getStore(),
    want = k?.expectDraft;
  k?.locked.push(p);
  if (!k || want === undefined) return;
  k.expectDraft = undefined;
  if (want !== (await draftVersion(q, p))) throw new EngineError('conflict', `the Draft changed since version ${want}`);
}
// The running transaction changed no Draft it locked (it only put a job on the queue; the job's switch moves the version):
// no touch at its commit.
export const untouched = () => void calls.getStore()?.locked.splice(0);
// A touch; every 1,024th also folds the committed touches it sees into one row of their sum (so the version reads few
// rows). The sum holds: a touch in flight is not seen, so it stays; of two folding at once the second skips what the
// first deleted and never sees its sum.
const touch = (p: Point) => sql`
  with t as (insert into touch (branch, draft) values (${p.branch}, ${p.rev}) returning n % 1024 = 0 as folds),
  d as (delete from touch where branch = ${p.branch} and draft = ${p.rev} and (select folds from t) returning k)
  insert into touch (branch, draft, k)
  select ${p.branch}, ${p.rev}, sum(k) from d having count(*) > 0`;
export async function touched(q: Q) {
  for (const p of new Map(
    calls
      .getStore()
      ?.locked.splice(0)
      .map((x) => [`${x.branch}.${x.rev}`, x]),
  ).values()) {
    await q.query(touch(p));
    await q.query(leave(p)); // the change-set rows it made no longer a change
  }
}
// Stored request ids older than `before`: a retry with one is a new call.
export const forgetRequests = (q: Q, project: number, before: string) =>
  q.query(sql`delete from request where project = ${project} and at < ${before}`);
