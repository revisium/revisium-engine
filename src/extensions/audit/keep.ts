import { EngineError } from '../../engine/foundation/types/index.ts';
import type { AuditStore } from './store/open-store.ts';
import type { Keep } from './store/cut.ts';

const WINDOW = /^\d+[dhms]$/;

export function settableKeep(keep: Partial<Keep> = {}): Partial<Keep> {
  const bad = [keep.events, keep.edits].find((w) => w != null && !(typeof w === 'string' && WINDOW.test(w)));
  if (bad !== undefined) {
    throw new EngineError('invalid_data', `no window ${JSON.stringify(bad)}: '<n>d', '<n>h', '<n>m', '<n>s' or null`);
  }
  return keep;
}

// The windows when none is stored.
export function fallbackKeep(keep?: Partial<Keep>): Keep {
  return { events: null, edits: '90d', ...settableKeep(keep) };
}

export async function cutOnce(store: AuditStore, fallback: Keep): Promise<boolean> {
  return store.cut(await store.windows(fallback));
}
