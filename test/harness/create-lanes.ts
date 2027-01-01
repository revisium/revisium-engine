// The lanes of the suite: one database per Vitest worker (VITEST_POOL_ID), `<TEST_DB_PREFIX>_l<n>`, on PG_URL. Each test
// file gets it afresh (lane-database.ts); the run drops every lane's database when it ends (`teardown`, the global setup).
import pg from 'pg';

const PG_URL = process.env.PG_URL ?? 'postgres://postgres:engine@localhost:5480';
const PREFIX = process.env.TEST_DB_PREFIX ?? 'test';

export const laneDatabase = (worker: string) => `${PREFIX}_l${worker}`;
export const direct = (database: string) => `${PG_URL}/${database}`;

async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client(direct('postgres'));
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

// The databases whose names match `like` are dropped.
async function dropLike(like: string): Promise<void> {
  await admin(async (c) => {
    const { rows } = await c.query('select datname from pg_database where datname like $1', [like]);
    for (const r of rows) await c.query(`drop database if exists "${r.datname}" with (force)`);
  });
}

// A lane database made afresh: it and the ones tests derive from its name (<name>_a, <name>_b) dropped, then made.
export async function freshDatabase(name: string): Promise<void> {
  await dropLike(name);
  await dropLike(`${name}\\_%`);
  await admin((c) => c.query(`create database "${name}"`));
}

export async function teardown(): Promise<void> {
  await dropLike(`${PREFIX}\\_l%`);
}
