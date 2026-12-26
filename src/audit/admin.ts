import { EngineError, type Page } from '../engine/foundation/types/types.ts';
import { readLog, type AuditApi, type AuditEvent, type Base, type LogFilter } from './api.ts';
import { cutOnce, settableKeep } from './keep.ts';
import { LEVELS, settableLevel, type Level } from './levels.ts';
import type { AuditStorage } from './storage.ts';
import type { Keep } from './store/cut.ts';

export type AuditAdmin = Omit<AuditApi, 'log'> & {
  log(f?: LogFilter & { project?: number }): Promise<Page<AuditEvent>>;
  level(): Promise<Level>;
  setLevel(level: Level): Promise<void>;
  eraseActor(id: string): Promise<{ records: number }>;
  setKeep(keep: Partial<Keep>): Promise<void>;
  keep(): Promise<Keep>;
  cut(): Promise<{ done: boolean }>;
};

// What the root's member changes of the recorder: its level, and the windows when none is stored.
export type Settings = { level(): number; setLevel(level: number): void; fallback: Keep };

export function adminApi(base: Base, storage: AuditStorage, project: AuditApi, settings: Settings): AuditAdmin {
  // oxlint-disable-next-line no-restricted-properties -- the plugin API's query, not SQL
  const { query, call } = base;
  return {
    ...project,
    log: ({ project: other, ...f } = {}) => readLog(query, storage, other ?? base.project, f),
    level: async () => LEVELS[settings.level()],
    setLevel: (to) => setLevel(base, settings, to),
    eraseActor: (id) => eraseActor(base, storage, id),
    async setKeep(keep) {
      const given = settableKeep(keep);
      await call((own) => own(storage).setWindows(given));
    },
    keep: () => query((own) => own(storage).windows(settings.fallback)),
    cut: async () => ({ done: await call((own) => cutOnce(own(storage), settings.fallback)) }),
  };
}

// Checked in its transaction's body, which a replay of a stored request skips, and set once that transaction has
// committed: a failed change keeps nothing, and a replay never undoes a later change.
async function setLevel(base: Base, settings: Settings, to: Level): Promise<void> {
  let next: number | undefined;
  await base.call(async () => {
    next = settableLevel(to);
  });
  if (next !== undefined) {
    settings.setLevel(next);
  }
}

async function eraseActor(base: Base, storage: AuditStorage, id: string): Promise<{ records: number }> {
  if (typeof id !== 'string' || id === '') {
    throw new EngineError('invalid_data', 'an actor id is a non-empty string');
  }
  return { records: await base.call((own) => own(storage).erase(id)) };
}
