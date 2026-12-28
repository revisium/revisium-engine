import { readFileSync } from 'node:fs';
import { EngineError } from '../../engine/foundation/types/index.ts';
import type { Job, Point, Q, Storage } from '../authoring.ts';
import { forgetFreedKeys, freedAmong, freedKeys } from './store/freed.ts';
import {
  heldKeys,
  insertHolds,
  promoteHolds,
  releaseJobHolds,
  releaseProjectHolds,
  usageOf,
  type Usage,
} from './store/holds.ts';

export type FilesAdmin = {
  freed(): Promise<string[]>;
  forgetFreed(keys: string[]): Promise<void>;
  usage(projects?: string[]): Promise<Usage[]>;
};

type Holds = ReturnType<typeof openHolds>;

const PACKAGE_JOBS = ['import', 'apply'];

export const FILES: Storage<Holds, FilesAdmin> = {
  name: 'files',
  format: 1,
  ddl: readFileSync(new URL('./store/schema.sql', import.meta.url), 'utf8'),
  open: openHolds,

  async switched(q, job) {
    if (isPackageJob(job)) {
      await promoteHolds(q, job.id);
    }
  },

  async cleaned(q, job) {
    if (isPackageJob(job)) {
      await releaseJobHolds(q, job.id);
    }
  },

  async purged(q, gone) {
    if (gone.project !== undefined) {
      await releaseProjectHolds(q, gone.project);
    }
  },

  // oxlint-disable-next-line no-restricted-properties -- the plugin API's query, not SQL
  admin: ({ query, call }) => ({
    freed: () => query((own) => own(FILES).freed()),
    forgetFreed: (keys) => call((own) => own(FILES).forget(keys)),
    usage: (projects) => query((own) => own(FILES).usage(projects)),
  }),
};

function isPackageJob(job: Job): boolean {
  return PACKAGE_JOBS.includes(job.kind);
}

function openHolds(q: Q, p?: Point) {
  return {
    held: (keys: string[], job?: string) => heldKeys(q, p, keys, job),
    hold: (held: { key: string; info: unknown }[], job?: string) => holdKeys(q, p, held, job),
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
