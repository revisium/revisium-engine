import pg from 'pg';

// What the protocol's cancel request names: where `c` connected, and the key the server (or a pooler) gave it.
type Keyed = { host: string; port: number; processID: number; secretKey: number };
type Canceller = { connect(port: number | string, host?: string): void; cancel(processID: number, key: number): void };

// The statement `c` runs, cancelled by the protocol's cancel request on a connection of its own (pg's Connection: the
// request names `c`'s key, not a backend), so a pooler passes it to the server that runs `c`'s statement and drops it
// when none does; the server ignores one that comes between statements. Settles once the request is sent and its
// connection closed.
export function cancelStatement(c: pg.PoolClient): Promise<void> {
  const { host, port, processID, secretKey } = c as unknown as Keyed;
  const con = new pg.Connection() as unknown as Canceller & pg.Connection;
  return new Promise((resolve) => {
    con.once('connect', () => con.cancel(processID, secretKey));
    con.once('end', () => resolve());
    con.once('error', () => resolve());
    connectTo(con, host, port);
  });
}

// As pg's client connects: a host that is a path names the folder of a Unix socket.
function connectTo(con: Canceller, host: string, port: number) {
  if (host.startsWith('/')) {
    con.connect(`${host}/.s.PGSQL.${port}`);
    return;
  }
  con.connect(port, host);
}
