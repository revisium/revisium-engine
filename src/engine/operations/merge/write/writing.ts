import type { Ctx, Event } from '../../../runtime/plugin-host/index.ts';
import type { Schemas } from '../../../data/tables/catalog.ts';
import type { WritePath } from '../../../data/rows/write.ts';

export type Table = Awaited<ReturnType<Schemas['tables']>>[number];

// The plan written as ordinary Draft writes through the write path: the events so far, verified at the end.
export type Writing = { path: WritePath; ctx: Ctx; events: Event[] };

export async function persistStep(w: Writing, e: Event, write: () => Promise<unknown>): Promise<void> {
  await w.path.persist(w.ctx, e, write);
  w.events.push(e);
}
