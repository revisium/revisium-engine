import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { test } from 'node:test';
import type pg from 'pg';
import { cancelStatement, releaseClient } from './backends.ts';

// A server that takes the cancel request and never answers or closes: a stalled proxy.
async function stalled() {
  const sockets: Socket[] = [];
  let open = 0;
  const server = createServer((s) => {
    sockets.push(s);
    open += 1;
    s.resume().on('close', () => (open -= 1));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const closed = () => sockets.length > 0 && open === 0;
  return { port, closed, stop: () => (sockets.forEach((s) => s.destroy()), server.close()) };
}

void test('a cancel that a stalled proxy never settles ends after its bound, its socket gone, the client discarded', async () => {
  const proxy = await stalled();
  let discarded: unknown;
  const c = {
    host: '127.0.0.1',
    port: proxy.port,
    processID: 1,
    secretKey: 2,
    release: (d: unknown) => (discarded = d),
  };
  try {
    const started = Date.now();
    const timedOut = await Promise.race([
      cancelStatement(c as unknown as pg.PoolClient, 200).then(() => false),
      new Promise((resolve) => setTimeout(resolve, 2_000, true)),
    ]);
    assert.equal(timedOut, false, 'the cancel did not settle');
    assert.ok(Date.now() - started >= 200, 'the cancel settled before its bound');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(proxy.closed(), 'the cancel socket is left open');
    releaseClient(c as unknown as pg.PoolClient);
    assert.equal(discarded, true, 'the client went back to its pool');
  } finally {
    proxy.stop();
  }
});

// A proxy that takes the cancel request and resets the connection: it may still forward the request late.
async function resetting() {
  const server = createServer((s) => s.once('data', () => s.resetAndDestroy()));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as { port: number }).port, stop: () => server.close() };
}

void test('a cancel whose connection fails after the request was sent leaves the client discarded', async () => {
  const proxy = await resetting();
  let discarded: unknown;
  const c = {
    host: '127.0.0.1',
    port: proxy.port,
    processID: 1,
    secretKey: 2,
    release: (d: unknown) => (discarded = d),
  };
  try {
    await cancelStatement(c as unknown as pg.PoolClient, 2_000);
    releaseClient(c as unknown as pg.PoolClient);
    assert.equal(discarded, true, 'the client went back to its pool');
  } finally {
    proxy.stop();
  }
});
