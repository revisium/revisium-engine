import { EngineError } from '../types/index.ts';
import { SCHEMA } from './store/fragments.ts';
import { createTables } from './store/schema.ts';
import { enginePresence, stamp, stampRows, type StampRow } from './store/stamps.ts';
import type { Q } from './types.ts';

// A later engine that changes the tables raises it; a database of an earlier format is refused, not converted.
export const FORMAT = 10;

export const ENGINE = 'engine';

// Null when the engine's tables are not there. A database in another engine format, or with some of the tables only,
// is refused: nothing is dropped or changed.
export async function stamps(q: Q): Promise<Map<string, number> | null> {
  const present = await enginePresence(q);
  if (!present.tables && !present.stamped) {
    return null;
  }
  const found = stampsByOwner(present.stamped ? await stampRows(q) : []);
  if (found.get(ENGINE) !== FORMAT) {
    throw new EngineError(
      'unsupported',
      `the engine's tables in schema ${SCHEMA} are in storage format ${found.get(ENGINE) ?? 'unknown'}; this engine reads format ${FORMAT}`,
    );
  }
  return found;
}

// `owners`: the DDL of the modules that own tables, in a fixed order (api/lifecycle.ts).
export async function createSchema(q: Q, owners: string[]): Promise<void> {
  await createTables(q, owners);
  await stamp(q, ENGINE, FORMAT);
}

function stampsByOwner(rows: StampRow[]): Map<string, number> {
  return new Map(rows.map((row) => [row.owner ?? ENGINE, row.version]));
}
