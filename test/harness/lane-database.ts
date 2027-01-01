// Before each test file of the suite: its worker's lane database made afresh. The engine connects through POOLER_URL
// when it is set (PgBouncer, transaction mode); the tests' own side connections (SIDE_URL) and the setup stay direct.
import { direct, freshDatabase, laneDatabase } from './create-lanes.ts';

if (!process.env.VITEST_POOL_ID) {
  throw new Error('lane-database.ts runs as a Vitest setup file: VITEST_POOL_ID is not set');
}

const database = laneDatabase(process.env.VITEST_POOL_ID);
await freshDatabase(database);
process.env.SIDE_URL = direct(database);
process.env.DATABASE_URL = process.env.POOLER_URL ? `${process.env.POOLER_URL}/${database}` : direct(database);
