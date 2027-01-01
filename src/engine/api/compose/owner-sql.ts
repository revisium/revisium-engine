import type pg from 'pg';
import { SNAPSHOT, transaction, type Q, type Scope } from '../../foundation/db/index.ts';
import type { Outside, Own } from '../../runtime/plugin-host/index.ts';
import { writeTransaction } from '../../versioning/call-context/index.ts';
import { alive } from '../../versioning/branches/index.ts';

export function outside(db: pg.Pool) {
  return (s: Scope): Outside => ({
    query: (fn) => transaction(db, async (c) => fn(await liveOwn(c, s)), SNAPSHOT),
    call: (fn) => writeTransaction(db, async (c) => fn(await liveOwn(c, s))),
  });
}

async function liveOwn(c: pg.PoolClient, s: Scope): Promise<Own> {
  await alive(c, s.project);
  return ownAt(c);
}

const ownAt =
  (q: Q): Own =>
  (s) =>
    s.open(q);
