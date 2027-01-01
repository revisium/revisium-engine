import type { Point, Q } from '../../foundation/db/index.ts';
import { EngineError } from '../../foundation/types/index.ts';
import { calls, pending } from './context.ts';
import { touchCount, touchDraft } from './store/touches.ts';

// A Draft's version: its number and how many committed transactions touched it (each that locked it adds a row, so
// concurrent writers never queue on it). A writer in flight is not counted; once it commits the count is higher, so a
// version read meanwhile is stale.
export const draftVersion = async (q: Q, p: Point) => `${p.rev}.${await touchCount(q, p)}`;

// The version once the write's transaction commits, its own touch counted. A writer committing meanwhile makes it
// stale, so `expectDraft` with it is refused, never wrongly admitted.
export const drafted = async (q: Q, p: Point) => ({ draft: `${p.rev}.${(await touchCount(q, p)) + 1}`, ...pending() });

// `expectDraft` locks exclusively, so no writer is in flight when it is compared.
export const checking = () => calls.getStore()?.expectDraft !== undefined;

// `expectDraft` is compared once, at the first Draft the call locks.
export async function locked(q: Q, p: Point): Promise<void> {
  const k = calls.getStore();
  const want = k?.expectDraft;
  k?.locked.push(p);
  if (!k || want === undefined) {
    return;
  }
  k.expectDraft = undefined;
  if (want !== (await draftVersion(q, p))) {
    throw new EngineError('conflict', `the Draft changed since version ${want}`);
  }
}

// The transaction changed no Draft it locked: it only queued a job, whose switch moves the version.
export const untouched = () => {
  calls.getStore()?.locked.splice(0);
};

// Before the commit of a write transaction: each Draft it locked, touched once.
export async function touchLockedDrafts(q: Q): Promise<void> {
  const k = calls.getStore();
  if (!k) {
    return;
  }
  for (const p of distinctDrafts(k.locked.splice(0))) {
    await touchDraft(q, p);
    await k.upkeep.afterTouch(q, p);
  }
}

function distinctDrafts(points: Point[]): Point[] {
  return [...new Map(points.map((p) => [`${p.branch}.${p.rev}`, p])).values()];
}
