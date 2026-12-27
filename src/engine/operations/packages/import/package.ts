import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EngineError, type Select } from '../../../foundation/types/types.ts';
import { PACKAGE, piecePath, sha } from '../format.ts';
import type { Manifest, Part } from './types.ts';

export const invalid = (message: string, rows: Select[] = []): never => {
  throw new EngineError('invalid_data', message, rows);
};

function bytes(dir: string, path: string) {
  if (!existsSync(join(dir, path))) {
    invalid(`${path}: not in the package folder`);
  }

  return readFileSync(join(dir, path));
}

// The manifest of `dir`, when its sha256 is `digest`.
export function manifest(dir: string, digest: string): Manifest {
  const b = bytes(dir, 'manifest.json');
  if (sha(b) !== digest) {
    invalid('manifest.json does not have the checksum given');
  }

  const m = JSON.parse(b.toString('utf8'));
  const foreign = m.format !== 'revisium.export' || m.version !== PACKAGE;
  if (foreign) {
    throw new EngineError('unsupported', `not a package this engine reads: ${m.format} ${m.version}`);
  }

  return m;
}

// A part's lines, read whole: the bytes parsed are the bytes checked against the manifest.
export function read(dir: string, part: Part): any[] {
  const b = bytes(dir, part.path);
  const lines = b.toString('utf8').split('\n');
  lines.pop();
  const altered = sha(b) !== part.digest || lines.length !== part.lines;
  if (altered) {
    invalid(`${part.path}: its checksum or line count is not the manifest's`);
  }

  return lines.map((l, i) => {
    try {
      return JSON.parse(l);
    } catch {
      return invalid(`${part.path} line ${i + 1}: not JSON`);
    }
  });
}

export const pieces = (m: Manifest, table: string) =>
  m.parts.filter((p) => p.kind === 'rows' && p.table === table).sort((a, b) => a.n! - b.n!);

export const partOf = (m: Manifest, kind: string) => m.parts.find((p) => p.kind === kind)!;

// One catalog and one file list at their paths; every table of the catalog has pieces 1…k at their paths, nothing else.
export function complete(m: Manifest, tables: string[]) {
  for (const [kind, path] of [
    ['catalog', 'catalog.ndjson'],
    ['files', 'files.ndjson'],
  ]) {
    if (m.parts.filter((p) => p.kind === kind && p.path === path).length !== 1) {
      invalid(`the manifest must list ${path} once`);
    }
  }

  const listed = (p: Part) => ['catalog', 'files'].includes(p.kind) || (p.kind === 'rows' && tables.includes(p.table!));
  if (!m.parts.every(listed)) {
    invalid('the manifest lists a part of no table of the catalog');
  }

  const numbered = (t: string) =>
    pieces(m, t).length > 0 && pieces(m, t).every((p, i) => p.n === i + 1 && p.path === piecePath(t, i + 1));
  for (const t of tables) {
    if (!numbered(t)) {
      invalid(`${t}: its pieces are not 1…k at their paths`);
    }
  }
}
