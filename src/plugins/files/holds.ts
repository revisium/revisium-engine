import { EngineError } from '../../engine/foundation/types/types.ts';
import type { Point, Q } from '../authoring.ts';
import { forgetFreedKeys, freedAmong, freedKeys } from './store/freed.ts';
import { heldKeys, insertHolds, promoteHolds, releaseJobHolds, releaseProjectHolds, usageOf } from './store/holds.ts';

export type Holds = ReturnType<typeof openHolds>;

export function openHolds(q: Q, p?: Point) {
  return {
    held: (keys: string[], job?: string) => heldKeys(q, p, keys, job),
    hold: (held: { key: string; info: unknown }[], job?: string) => holdKeys(q, p, held, job),
    promote: (job: string) => promoteHolds(q, job),
    drop: (job: string) => releaseJobHolds(q, job),
    purge: (project: number) => releaseProjectHolds(q, project),
    freed: () => freedKeys(q),
    forget: (keys: string[]) => forgetFreedKeys(q, keys),
    usage: (names?: string[]) => usageOf(q, names),
  };
}

// A freed key's bytes may be half deleted: it takes no new hold until the host forgets it.
async function holdKeys(q: Q, p: Point | undefined, held: { key: string; info: unknown }[], job?: string) {
  const freed = await freedAmong(
    q,
    held.map((h) => h.key),
  );
  if (freed.length) {
    throw new EngineError('exists', `files being deleted by the host: ${freed.join(', ')}`);
  }
  await insertHolds(q, p, held, job);
}
