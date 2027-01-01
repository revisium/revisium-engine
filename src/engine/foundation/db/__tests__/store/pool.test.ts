import assert from 'node:assert/strict';
import { test } from 'vitest';
import type pg from 'pg';
import { clientsWithin } from '../../store/pool.ts';

// A pool whose first connect gives a client and whose second fails.
function halfFailing() {
  const released: unknown[] = [];
  let n = 0;
  const client = { release: (e?: unknown) => released.push(e ?? 'released') };
  const connect = () => (n++ === 0 ? Promise.resolve(client) : Promise.reject(new Error('connection refused')));
  return { pool: { connect } as unknown as pg.Pool, released };
}

test('a pair checkout whose second connect fails gives the first client back and fails with that error', async () => {
  const { pool, released } = halfFailing();
  await assert.rejects(clientsWithin(pool, 2, 1000), /connection refused/);
  assert.equal(released.length, 1, 'the client that connected was not given back');
});
