import type { Path } from '../../../engine/foundation/types/index.ts';
import { fields, map, pointer, type Node } from '../../contract.ts';
import { KEYWORD, type File } from './file-versions.ts';

export function mapFiles(nodes: Node[], data: unknown, fn: (f: File, at: Path) => File): unknown {
  return fields(nodes, KEYWORD).reduce(
    (d, f) => map(d, f.keys, (x, at) => (x && typeof x === 'object' ? fn(x, at) : x)),
    data,
  );
}

export function filesOf(nodes: Node[], data: unknown): File[] {
  const out: File[] = [];
  mapFiles(nodes, data, (f) => {
    out.push(f);
    return f;
  });
  return out;
}

export function assetsOf(nodes: Node[], data: unknown): { key: string; [k: string]: unknown }[] {
  const out: { key: string; [k: string]: unknown }[] = [];
  mapFiles(nodes, data, (f, at) => {
    out.push(assetOf(f, at));
    return f;
  });
  return out;
}

function assetOf(f: File, at: Path) {
  return {
    key: f.fileId,
    fileId: f.fileId,
    digest: f.hash ?? '',
    size: f.size ?? 0,
    mimeType: f.mimeType ?? '',
    url: f.url,
    at: pointer(at),
  };
}
