import type pg from 'pg';
import sql from 'sql-template-tag';
import type { Q } from '../types.ts';
import { SCHEMA, ident, keyword } from './fragments.ts';
import { WRITTEN } from './statistics.ts';

// The settings hold per transaction, never per session: a transaction-mode pooler hands every transaction to any
// server session. A statement outside a transaction names its schema.
const SETTINGS = sql`set local search_path = ${ident(SCHEMA)}; set local jit = off`;

// One round trip with no parameters, so the statements go as one text.
const BEGIN = (mode = '') => sql`begin ${keyword(mode)}; ${SETTINGS}`;

const BIG = 1000;

// `big()`, before the commit: the transaction changed more than 1,000 versions, so fresh statistics follow it.
export async function begin(c: Q, mode = '') {
  const results = (await c.query(sql`${BEGIN(mode)}; ${WRITTEN}`)) as unknown as pg.QueryResult[];
  const start: number = results.at(-1)!.rows[0].n;
  return { big: async () => (await c.query(WRITTEN)).rows[0].n - start > BIG };
}

export const beginPlain = (q: Q) => q.query(BEGIN());

export const commit = (q: Q) => q.query(sql`commit`);

export const rollback = (q: Q) => q.query(sql`rollback`);

// `fn` on `c` in a transaction of its own, with the settings; rolled back when it fails.
export async function alone<T>(c: Q, fn: () => Promise<T>): Promise<T> {
  await beginPlain(c);
  try {
    const out = await fn();
    await commit(c);
    return out;
  } catch (e) {
    await rollback(c).catch(() => undefined);
    throw e;
  }
}

export const setSavepoint = (q: Q) => q.query(sql`savepoint replay`);

export const releaseSavepoint = (q: Q) => q.query(sql`release savepoint replay`);

export const returnToSavepoint = (q: Q) => q.query(sql`rollback to savepoint replay`);
