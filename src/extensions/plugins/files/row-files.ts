import type { Path } from '../../../engine/foundation/types/index.ts';
import { fields, map, pointer, type Asset, type Node } from '../../contract.ts';
import { KEYWORD } from './file-documents.ts';
import type { FileData } from './file-value.ts';

export type Row = { id: string; data: unknown };

type EachFile = (file: FileData, at: Path) => FileData;

export function mapFiles(nodes: Node[], data: unknown, fn: EachFile): unknown {
  let mapped = data;

  for (const field of fields(nodes, KEYWORD)) {
    mapped = map(mapped, field.keys, (value, at) => mapFile(value, at, fn));
  }

  return mapped;
}

export function filesOf(nodes: Node[], data: unknown): FileData[] {
  const files: FileData[] = [];

  mapFiles(nodes, data, (file) => {
    files.push(file);
    return file;
  });

  return files;
}

export function assetsOf(nodes: Node[], data: unknown): Asset[] {
  const assets: Asset[] = [];

  mapFiles(nodes, data, (file, at) => {
    assets.push(assetOf(file, at));
    return file;
  });

  return assets;
}

function mapFile(value: unknown, at: Path, fn: EachFile): unknown {
  if (value && typeof value === 'object') {
    return fn(value as FileData, at);
  }

  return value;
}

function assetOf(file: FileData, at: Path): Asset {
  return {
    key: file.fileId,
    fileId: file.fileId,
    digest: file.hash ?? '',
    size: file.size ?? 0,
    mimeType: file.mimeType ?? '',
    url: file.url,
    at: pointer(at),
  };
}
