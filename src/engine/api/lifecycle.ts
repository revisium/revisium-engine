import type pg from 'pg';
import type { CloseOptions } from '../foundation/types/index.ts';
import { ENGINE, FORMAT, createSchema, dropSchema, setupLock, stamps } from '../foundation/db/index.ts';
import { upgradeOwners, type firstUse } from '../runtime/plugin-host/index.ts';
import type { Worker } from '../runtime/jobs/index.ts';
import { callTables, writeTransaction } from '../versioning/call-context/index.ts';
import { branchTables } from '../versioning/branches/index.ts';
import { versionTables } from '../versioning/versions/index.ts';
import { jobTables } from '../runtime/jobs/index.ts';
import { generationTables } from '../runtime/generations/index.ts';
import { partialTables } from '../operations/partial/index.ts';
import { retentionTables } from '../operations/retention/index.ts';
import { indexTables } from '../data/indexes/index.ts';
import type { Parts } from './compose/compose.ts';
import { newProject } from './handles/admin.ts';

// A table after the tables it references.
const TABLES = [
  branchTables,
  versionTables,
  callTables,
  jobTables,
  generationTables,
  partialTables,
  retentionTables,
  indexTables,
];

export type Running = { db: pg.Pool; jobs: pg.Pool; worker: Worker; checked: ReturnType<typeof firstUse> };

export function lifecycle({ db, jobs, worker, checked }: Running, parts: Parts) {
  return {
    async init() {
      await writeTransaction(db, async (c) => {
        await setupLock(c);
        const found = await stamps(c);
        if (!found) {
          await createSchema(c, TABLES);
          await newProject(parts.schemas, c, 'default');
        }
        await upgradeOwners(c, parts.storages, found ?? new Map([[ENGINE, FORMAT]]));
      });
      // After the commit: the next use reads the stamps it wrote.
      checked.void();
    },

    // Held against this engine's own worker (a step's locks and the drop's deadlock); calls in flight and other engines
    // on the database are the host's concern.
    async reset() {
      await worker.hold(async () => {
        await dropSchema(db);
        for (const s of parts.storages) {
          s.reset?.();
        }
        await this.init();
      });
    },

    async close(o: CloseOptions = {}) {
      await worker.stop(o.timeout);
      await db.end();
      if (jobs !== db) {
        await jobs.end();
      }
    },
  };
}
