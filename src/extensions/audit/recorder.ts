import type { Q, Recorder } from '../contract.ts';
import { adminApi, type AuditAdmin } from './admin.ts';
import { projectApi, type AuditApi } from './api.ts';
import { fallbackKeep } from './keep.ts';
import { ADMIN, EDITS, LEVELS, settableLevel, type Level } from './levels.ts';
import { editsOf, eventsOf } from './recording/facts-to-records.ts';
import { auditStorage } from './store/owned-storage.ts';
import type { Keep } from './store/cut.ts';
import { keepRecords } from './store/journal.ts';

const HOUR = 3_600_000;

export function audit(o: { level?: Level; keep?: Partial<Keep> } = {}): Recorder<AuditApi, AuditAdmin> {
  let level = settableLevel(o.level ?? 'changes');
  const fallback = fallbackKeep(o.keep);
  const erased = new WeakMap<Q, number>();
  const storage = auditStorage(erased, fallback);
  let cutQueued = 0;
  return {
    storage,
    takes: (kind) => (kind === 'rows' ? level >= EDITS : level > 0),
    async record(q, call, facts, queue) {
      const at = call.op === 'audit.setLevel' ? Math.max(level, ADMIN) : level; // also the change from or to `off`
      const events = eventsOf(call, facts, at, { was: LEVELS[level], records: erased.get(q) });
      const written = editsOf(call, facts);
      if (events.length || written.length) {
        await keepRecords(q, call, events, written);
      }
      const commit = facts.find((f) => f.kind === 'commit');
      if (commit && Date.now() - cutQueued > HOUR) {
        cutQueued = Date.now();
        await queue(commit.branch, 'cut');
      }
    },
    api: (base) => {
      const project = projectApi(base, storage);
      const settings = {
        level: () => level,
        setLevel: (next: number) => {
          level = next;
        },
        fallback,
      };
      return { project, engine: adminApi(base, storage, project, settings) };
    },
  };
}
