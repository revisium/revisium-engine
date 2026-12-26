import type { Point, Q } from '../plugins/authoring.ts';
import { eraseActor } from './store/actors.ts';
import { cutStep, storedWindows, storeWindows, type Keep } from './store/cut.ts';
import { editorsAt, writersOf, type Stamped } from './store/edits.ts';
import { digestsOf, logOf, type Filter } from './store/log.ts';
import { reads } from './store/reads.ts';

export type AuditStore = ReturnType<typeof openAudit>;

// `erased`: the records an erase hid, by its transaction's client, for the erase's own event.
export function openAudit(q: Q, p: Point | undefined, erased: WeakMap<Q, number>) {
  return {
    ...reads(q, p!),
    log: (project: number | string, f: Filter, limit: number) => logOf(q, project, f, limit),
    digests: (project: string, f: Filter, skip: number, limit: number) => digestsOf(q, project, f, { skip, limit }),
    erase: async (id: string) => {
      const records = await eraseActor(q, id);
      erased.set(q, records);
      return records;
    },
    writers: (tbl: string, versions: Stamped[]) => writersOf(q, p!, tbl, versions),
    editors: () => editorsAt(q, p!),
    cut: (keep: Keep) => cutStep(q, keep),
    setWindows: (keep: Partial<Keep>) => storeWindows(q, keep),
    windows: async (fallback: Keep): Promise<Keep> => ({ ...fallback, ...(await storedWindows(q)) }),
  };
}
