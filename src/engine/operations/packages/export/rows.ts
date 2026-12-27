import type pg from 'pg';
import { EngineError } from '../../../foundation/types/types.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';
import type { CtxOf, Plugin } from '../../../runtime/plugin-host/index.ts';
import { listRows, lossy } from '../../../versioning/versions/index.ts';
import type { Compiled, Schemas } from '../../../data/tables/catalog.ts';
import type { Edges } from '../../../data/refs/edges.ts';
import { readable } from '../../../data/refs/encode.ts';
import { assetsIn, piecePath } from '../format.ts';
import { openPart, type Writer } from './part.ts';

export type Uses = { db: pg.Pool; plugins: Plugin[]; schemas: Schemas; edges: Edges; ctxOf: CtxOf };

export type Exporting = {
  engine: Uses;
  q: Q;
  p: Point;
  out: Output;
  files: Writer;
  bytes: number;
};

// `filesUrl`: the base of the files' relative urls.
export type ExportOptions = { filesUrl?: string };

// Where a package is written, and how.
export type Output = { dir: string; o: ExportOptions };

type Rows = Awaited<ReturnType<typeof listRows>>;

const PIECE = 10_000;
const PAGE = 1_000;

// The pieces of table `t`, written; a number JavaScript cannot hold exactly is refused.
export async function exportTable(e: Exporting, t: Compiled) {
  const bad = await lossy(e.q, e.p, t.uid);
  if (bad) {
    throw new EngineError('unsupported', `${t.name}/${bad}: a number JavaScript cannot hold exactly`, [
      { table: t.name, id: bad },
    ]);
  }

  const pieces = [piece(e.out.dir, t.name, 1)];
  let rows = await listRows(e.q, e.p, t.uid, { after: null, limit: PAGE });
  while (rows.length) {
    await exportPage(e, t, pieces, rows);
    rows = await listRows(e.q, e.p, t.uid, { after: rows.at(-1)!.id, limit: PAGE });
  }

  return pieces.map((x) => x.done());
}

const piece = (dir: string, table: string, n: number) =>
  openPart(dir, { path: piecePath(table, n), kind: 'rows', table, n });

async function exportPage(e: Exporting, t: Compiled, pieces: Writer[], rows: Rows) {
  const lines = (await readable(e.engine.edges, e.engine.ctxOf(e.q, e.p), t.nodes, rows)).map((r) => ({
    uid: r.uid,
    id: r.id,
    createdAt: r.created,
    updatedAt: r.updated,
    data: r.data,
  }));
  for (let i = 0, room; i < lines.length; i += room) {
    if (pieces.at(-1)!.out.lines === PIECE) {
      pieces.push(piece(e.out.dir, t.name, pieces.length + 1));
    }

    room = PIECE - pieces.at(-1)!.out.lines;
    pieces.at(-1)!.add(lines.slice(i, i + room));
  }

  e.files.add(filesOf(e, t, rows));
}

// The file lines of a page's rows; their sizes count towards the manifest's.
function filesOf(e: Exporting, t: Compiled, rows: Rows) {
  const lines = [];
  for (const r of rows) {
    for (const { key: _, url, ...a } of assetsIn(e.engine.plugins, t.nodes, r.data)) {
      e.bytes += Number(a.size) || 0;
      lines.push({ ...a, urls: urlsOf(url, e.out.o), table: t.name, id: r.id });
    }
  }

  return lines;
}

// A relative url is taken against the files' base.
function urlsOf(url: string | undefined, o: ExportOptions): string[] {
  if (!url) {
    return [];
  }

  if (/^\w+:/.test(url)) {
    return [url];
  }

  return [(o.filesUrl ?? '') + url];
}
