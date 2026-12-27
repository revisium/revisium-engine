// Export: one committed revision of a project as a folder. `catalog.ndjson` (every catalog
// row: kind, name, uid, schema as stored), `rows/<table>/<n>.ndjson` (pieces of up to PIECE rows in id order: uid, id, the
// two times, data with references as names), `files.ndjson` (what the plugins' `assets` find in the rows), and
// `manifest.json` last: path, kind, size, line count and sha256 of every part. Read in one snapshot at a fixed revision,
// a page at a time, so memory does not grow with the table; the same revision gives the same bytes.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EngineError, type At } from '../../../foundation/types/types.ts';
import { type Point, type Q, type Scope, freshStatistics, snapshot } from '../../../foundation/db/index.ts';
import { writeTransaction } from '../../../versioning/calls/index.ts';
import { catalog } from '../../../data/tables/catalog.ts';
import { PACKAGE, ambiguous, lineKind, sha } from '../format.ts';
import { committed } from '../store/export.ts';
import { openPart } from './part.ts';
import { exportTable, type Exporting, type Uses } from './rows.ts';

// A package to write: the project it names as its source, its folder, the base of the files' relative urls.
export type Export = { project: string; dir: string; filesUrl?: string };

// One committed revision as a folder; returns the checksum of its manifest. A Draft cannot be exported.
export async function exported(engine: Uses, s: Scope, at: At, x: Export) {
  if (!('rev' in at) && at.at === 'draft') {
    throw new EngineError('unsupported', 'a Draft cannot be exported: commit first');
  }

  await writeTransaction(engine.db, freshStatistics); // pages planned on a table a big write has just filled run 5-10x slower
  return snapshot(engine.db, s, at, (q, p) => exportTo(engine, q, p, x));
}

// The package of revision `p` into its folder; returns the checksum of its manifest.
async function exportTo(engine: Uses, q: Q, p: Point, x: Export) {
  const src = await committed(q, p);
  if (!src) {
    throw new EngineError('not_found', `no committed revision: ${p.rev}`);
  }

  const tables = await engine.schemas.tables(q, p);
  const cat = openPart(x.dir, { path: 'catalog.ndjson', kind: 'catalog' });
  const files = openPart(x.dir, { path: 'files.ndjson', kind: 'files' });
  ambiguous(engine.edges, tables);
  cat.add(
    (await catalog(q, p)).content.map((r) => ({ kind: lineKind(r.id), name: r.id, uid: r.uid, schema: r.data.schema })),
  );
  const parts = [cat.done()];
  const e: Exporting = { engine, q, p, dir: x.dir, filesUrl: x.filesUrl, files, bytes: 0 };
  for (const t of tables) {
    parts.push(...(await exportTable(e, t)));
  }

  parts.push(files.done());
  const source = {
    project: x.project,
    branch: src.name,
    revision: String(p.rev),
    committedAt: new Date(src.at).toISOString(),
  };
  const manifest = JSON.stringify(
    { format: 'revisium.export', version: PACKAGE, source, parts, files: { count: files.out.lines, size: e.bytes } },
    null,
    2,
  );
  writeFileSync(join(x.dir, 'manifest.json'), manifest);
  return sha(manifest);
}
