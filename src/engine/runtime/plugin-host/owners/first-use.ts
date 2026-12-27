import type pg from 'pg';
import { ENGINE, FORMAT, SNAPSHOT, stamps, transaction } from '../../../foundation/db/index.ts';
import type { Storage } from '../storage.ts';
import { EngineError } from '../../../foundation/types/types.ts';

export function firstUse(db: pg.Pool, storages: Storage[]) {
  const own = [[ENGINE, FORMAT], ...storages.map((s) => [s.name, s.format])].map(String).sort();
  let passed = false;
  return {
    async ready() {
      if (passed) {
        return;
      }
      const stamped = [...((await transaction(db, stamps, SNAPSHOT)) ?? [])].map(String).sort();
      if (String(stamped) !== String(own)) {
        throw new EngineError(
          'unsupported',
          `the database's formats [${stamped.join('; ')}] are not this engine's [${own.join('; ')}]: init`,
        );
      }
      passed = true;
    },
    void: () => (passed = false),
  };
}
