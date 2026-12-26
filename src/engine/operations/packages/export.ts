// Export: one committed revision of a project as a folder. `catalog.ndjson` (every catalog
// row: kind, name, uid, schema as stored), `rows/<table>/<n>.ndjson` (pieces of up to PIECE rows in id order: uid, id, the
// two times, data with references as names), `files.ndjson` (what the plugins' `assets` find in the rows), and
// `manifest.json` last: path, kind, size, line count and sha256 of every part. Read in one snapshot at a fixed revision,
// a page at a time, so memory does not grow with the table; the same revision gives the same bytes.
import { createHash, type Hash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type pg from 'pg';
import { EngineError, type At } from '../../foundation/types/types.ts';
import { BUILTIN, catalog, kindOf, type Schemas } from '../../data/tables/catalog.ts';
import type { Node } from '../../foundation/schema-model/tree.ts';
import { listRows, lossy } from '../../versioning/versions/index.ts';
import { committed } from './store/package.ts';
import { type Point, type Q, type Scope, freshStatistics, snapshot } from '../../foundation/db/index.ts';
import { writeTransaction } from '../../versioning/calls/index.ts';
import type { CtxOf, Plugin } from '../../runtime/plugin-host/plugin.ts';
import type { Edges } from '../../data/refs/edges.ts';
import { readable } from '../../data/refs/encode.ts';

type Uses = { db: pg.Pool; plugins: Plugin[]; schemas: Schemas; edges: Edges; ctxOf: CtxOf };
const PIECE = 10_000;
const PAGE = 1_000;
const digestOf = (hash: Hash) => 'sha256:' + hash.digest('hex');
export const sha = (x: string | Buffer) => digestOf(createHash('sha256').update(x));
export const lineKind = (id: string) =>
  id.startsWith(BUILTIN) ? 'builtin' : kindOf(id) === 'def' ? 'definition' : 'table';
// The package format: 3 holds documents in the written form where links, references and formulas are kinds (an older
// package is refused).
export const PACKAGE = 3;
export const piecePath = (table: string, n: number) =>
  `rows/${encodeURIComponent(table)}/${String(n).padStart(5, '0')}.ndjson`;

// A field reference holds a field's path inside the package: with a property named `a.b` or `a[]` that path is ambiguous,
// so a package (export and import alike) that has both is refused.
export function ambiguous(edges: Edges, tables: { name: string; nodes: Node[] }[]) {
  if (!tables.some((t) => edges.edgesOf(t.nodes).some((e) => e.of))) return;
  for (const t of tables)
    for (const n of t.nodes)
      if (n.path?.some((k) => k.includes('.') || k.endsWith('[]')))
        throw new EngineError(
          'unsupported',
          `${t.name}: property ${n.path.at(-1)} beside a field reference (its path would be ambiguous)`,
          [{ table: t.name }],
        );
}

// A part written a batch of lines at a time, with its size, line count and checksum as written.
function part(dir: string, entry: Record<string, unknown>) {
  const file = join(dir, entry.path as string);
  const hash = createHash('sha256');
  const out = { ...entry, lines: 0, size: 0, digest: '' };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '');
  const add = (xs: unknown[]) => {
    const text = xs.map((x) => JSON.stringify(x) + '\n').join('');
    appendFileSync(file, text);
    hash.update(text);
    out.lines += xs.length;
    out.size += Buffer.byteLength(text);
  };
  const done = () => {
    out.digest = digestOf(hash);
    return out;
  };
  return { add, out, done };
}

// The package of revision `p` into `dir`; returns the checksum of its manifest.
async function exportTo(engine: Uses, q: Q, p: Point, project: string, dir: string, o: { filesUrl?: string } = {}) {
  const src = await committed(q, p);
  if (!src) throw new EngineError('not_found', `no committed revision: ${p.rev}`);
  const tables = await engine.schemas.tables(q, p);
  const cat = part(dir, { path: 'catalog.ndjson', kind: 'catalog' });
  const files = part(dir, { path: 'files.ndjson', kind: 'files' });
  ambiguous(engine.edges, tables);
  cat.add(
    (await catalog(q, p)).content.map((r) => ({ kind: lineKind(r.id), name: r.id, uid: r.uid, schema: r.data.schema })),
  );
  const parts = [cat.done()];
  let bytes = 0;
  for (const t of tables) {
    const bad = await lossy(q, p, t.uid);
    if (bad)
      throw new EngineError('unsupported', `${t.name}/${bad}: a number JavaScript cannot hold exactly`, [
        { table: t.name, id: bad },
      ]);
    const pieces = [part(dir, { path: piecePath(t.name, 1), kind: 'rows', table: t.name, n: 1 })];
    for (
      let after = null, rows;
      (rows = await listRows(q, p, t.uid, { after, limit: PAGE })).length;
      after = rows.at(-1)!.id
    ) {
      const lines = (await readable(engine.edges, engine.ctxOf(q, p), t.nodes, rows)).map((r) => ({
        uid: r.uid,
        id: r.id,
        createdAt: r.created,
        updatedAt: r.updated,
        data: r.data,
      }));
      for (let i = 0, room; i < lines.length; i += room) {
        if (pieces.at(-1)!.out.lines === PIECE)
          pieces.push(
            part(dir, {
              path: piecePath(t.name, pieces.length + 1),
              kind: 'rows',
              table: t.name,
              n: pieces.length + 1,
            }),
          );
        room = PIECE - pieces.at(-1)!.out.lines;
        pieces.at(-1)!.add(lines.slice(i, i + room));
      }
      const used = rows.flatMap((r) =>
        engine.plugins
          .flatMap((pl) => pl.assets?.(t.nodes, r.data) ?? [])
          .map(
            ({ key: _, url, ...a }) => (
              (bytes += Number(a.size) || 0),
              { ...a, urls: url ? [(/^\w+:/.test(url) ? '' : (o.filesUrl ?? '')) + url] : [], table: t.name, id: r.id }
            ),
          ),
      );
      files.add(used);
    }
    parts.push(...pieces.map((x) => x.done()));
  }
  parts.push(files.done());
  const source = { project, branch: src.name, revision: String(p.rev), committedAt: new Date(src.at).toISOString() };
  const manifest = JSON.stringify(
    { format: 'revisium.export', version: PACKAGE, source, parts, files: { count: files.out.lines, size: bytes } },
    null,
    2,
  );
  writeFileSync(join(dir, 'manifest.json'), manifest);
  return sha(manifest);
}

// One committed revision as a folder; returns the checksum of its manifest. A Draft cannot be exported.
export async function exported(
  engine: Uses,
  s: Scope,
  project: string,
  at: At,
  dir: string,
  o?: { filesUrl?: string },
) {
  if (!('rev' in at) && at.at === 'draft')
    throw new EngineError('unsupported', 'a Draft cannot be exported: commit first');
  await writeTransaction(engine.db, freshStatistics); // pages planned on a table a big write has just filled run 5-10x slower
  return snapshot(engine.db, s, at, (q, p) => exportTo(engine, q, p, project, dir, o));
}
