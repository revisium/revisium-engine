import pg from 'pg';

// What the protocol's cancel request names: where `c` connected, and the key the server (or a pooler) gave it.
type Keyed = { host: string; port: number; processID: number; secretKey: number };
type Canceller = { connect(port: number | string, host?: string): void; cancel(processID: number, key: number): void };

// Clients a cancel was sent for that did not settle in time, or whose connection failed once the request was out: it may
// still land on their next statement.
const unsettled = new WeakSet<object>();

// The statement `c` runs, cancelled by the protocol's cancel request on a connection of its own (pg's Connection: the
// request names `c`'s key, not a backend), so a pooler passes it to the server that runs `c`'s statement and drops it
// when none does; the server ignores one that comes between statements. Settles once the request is sent and its
// connection closed, or after `ms`: the connection is destroyed then, and `c` is one to discard (`releaseClient`), as
// it is when the connection fails after the request was sent.
export function cancelStatement(c: pg.PoolClient, ms: number): Promise<void> {
  const { host, port, processID, secretKey } = c as unknown as Keyed;
  const con = new pg.Connection() as unknown as Canceller & pg.Connection;
  let sent = false;
  return new Promise((resolve) => {
    const late = setTimeout(() => {
      unsettled.add(c);
      con.stream.destroy();
      resolve();
    }, ms);
    const settled = () => (clearTimeout(late), resolve());
    con.once('connect', () => {
      con.cancel(processID, secretKey);
      sent = true;
    });
    con.once('end', settled);
    con.once('error', () => {
      if (sent) {
        unsettled.add(c);
      }
      settled();
    });
    connectTo(con, host, port);
  });
}

// Every statement on `c` refused with `refusal()` once `signal` has aborted, before it is sent, until the returned
// function restores `c`.
export function refusedOnceAborted(c: pg.PoolClient, signal: AbortSignal, refusal: () => Error): () => void {
  const send = c.query;
  c.query = ((...args: unknown[]) =>
    signal.aborted
      ? Promise.reject(refusal())
      : (send as (...a: unknown[]) => unknown).apply(c, args)) as typeof c.query;
  return () => {
    c.query = send;
  };
}

// The connection of `c` closed at once: its statement in flight fails, and `c` is discarded when it is released.
export function closeConnection(c: pg.PoolClient): void {
  unsettled.add(c);
  (c as unknown as { connection: { stream: { destroy(): void } } }).connection.stream.destroy();
}

// `c` back to its pool, or discarded when a cancel sent for it may still land.
export const releaseClient = (c: pg.PoolClient) => c.release(unsettled.has(c));

// As pg's client connects: a host that is a path names the folder of a Unix socket.
function connectTo(con: Canceller, host: string, port: number) {
  if (host.startsWith('/')) {
    con.connect(`${host}/.s.PGSQL.${port}`);
    return;
  }
  con.connect(port, host);
}
