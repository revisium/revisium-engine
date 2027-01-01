import type { Event } from '../../../runtime/plugin-host/index.ts';

// Removal events whose referrers their caller decided (a removeMany job, all its rows at once): engine state, not a
// field a plugin could set.
const decided = new WeakSet<Event>();

export function decide<E extends Event>(e: E): E {
  decided.add(e);

  return e;
}

export const isDecided = (e: Event) => decided.has(e);
