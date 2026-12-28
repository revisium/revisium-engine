import assert from 'node:assert/strict';
import { test } from 'node:test';
import type pg from 'pg';
import { rollback } from '../../foundation/db/index.ts';
import { Stopped, stoppable } from './stop.ts';

// A client whose statements (`rollback` here) wait until the test fails them, or its connection is closed. Its cancel
// requests go to a closed port, so they settle at once.
function waitingClient() {
  let fail: (e: unknown) => void = () => undefined;
  const c = {
    host: '127.0.0.1',
    port: 9,
    processID: 1,
    secretKey: 1,
    query: () => new Promise((_, reject) => (fail = reject)),
    connection: { stream: { destroy: () => fail(new Error('Connection terminated')) } },
  };
  return { c: c as unknown as pg.PoolClient, fail: (e: unknown) => fail(e) };
}

void test('a statement sent after the stop is refused as Stopped', async () => {
  const { c } = waitingClient();
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(
    stoppable(c, stop.signal, 1000, () => rollback(c)),
    Stopped,
  );
});

void test('a failure the stop did not cause keeps its error', async () => {
  const { c } = waitingClient();
  const stop = new AbortController();
  const taken = new Error('the name is taken');
  const work = async () => {
    stop.abort();
    throw taken;
  };
  await assert.rejects(stoppable(c, stop.signal, 1000, work), (e) => e === taken);
});

void test('a statement the stop cancelled fails as Stopped', async () => {
  const { c, fail } = waitingClient();
  const stop = new AbortController();
  const out = stoppable(c, stop.signal, 1000, () => rollback(c));
  stop.abort();
  fail(Object.assign(new Error('canceling statement due to user request'), { code: '57014' }));
  await assert.rejects(out, Stopped);
});

void test('a statement whose cancel is not answered loses its connection within the bound, as Stopped', async () => {
  const { c } = waitingClient();
  const stop = new AbortController();
  const out = stoppable(c, stop.signal, 50, () => rollback(c));
  const began = Date.now();
  stop.abort();
  await assert.rejects(out, Stopped);
  assert.ok(Date.now() - began < 1000, 'the statement outlived the bound');
});
